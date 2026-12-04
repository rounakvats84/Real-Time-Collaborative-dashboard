import * as Y from 'yjs';
import env from '../config/env.js';
import Document from '../models/Document.js';
import DocumentUpdate from '../models/DocumentUpdate.js';
import DocumentVersion from '../models/DocumentVersion.js';
import defaultBus from './redisBus.js';
import defaultMetrics from './metricsService.js';
import { replaceYTextContent, toUint8Array } from '../utils/yjsHelpers.js';

const MAX_BATCH_BEFORE_IMMEDIATE_FLUSH = 25;

export class CollaborationStore {
  constructor({
    bus = defaultBus,
    metrics = defaultMetrics,
    compactionThreshold = env.compactionThreshold,
    updateFlushMs = env.updateFlushMs,
  } = {}) {
    this.bus = bus;
    this.metrics = metrics;
    this.compactionThreshold = compactionThreshold;
    this.updateFlushMs = updateFlushMs;

    /**
     * Map<docId, {
     *   ydoc: Y.Doc,
     *   yText: Y.Text,
     *   title: string,
     *   versionNumber: number,
     *   docEpoch: number,
     *   pendingUpdates: Uint8Array[],
     *   uncompactedCount: number,
     *   flushing: boolean,
     *   compacting: boolean,
     *   flushTimer: NodeJS.Timeout | null,
     *   lastEditedBy: string | null,
     *   users: Map<socketId, { ... }>
     * }>
     */
    this.rooms = new Map();
    this.loadingRooms = new Map();
  }

  async loadRoom(docId) {
    const existing = this.rooms.get(docId);
    if (existing) {
      return existing;
    }

    if (this.loadingRooms.has(docId)) {
      return this.loadingRooms.get(docId);
    }

    const loadPromise = (async () => {
      try {
        const doc = await Document.findById(docId).select('+latestSnapshot +crdtState').lean();
        if (!doc) {
          return null;
        }

        const ydoc = new Y.Doc();
        const yText = ydoc.getText('content');
        const docEpoch = doc.docEpoch || 1;
        const baseBytes = toUint8Array(doc.latestSnapshot) || toUint8Array(doc.crdtState);

        if (baseBytes) {
          Y.applyUpdate(ydoc, baseBytes, 'db-load');
        } else if (doc.content) {
          ydoc.transact(() => {
            yText.insert(0, doc.content);
          }, 'init');
          const initialSnapshot = Buffer.from(Y.encodeStateAsUpdate(ydoc));
          await Document.findByIdAndUpdate(docId, {
            latestSnapshot: initialSnapshot,
            crdtState: initialSnapshot,
          });
        }

        // Replay incremental binary CRDT updates from MongoDB for this epoch
        const incrementalLogs = await DocumentUpdate.find({
          documentId: docId,
          epoch: docEpoch,
        })
          .sort({ createdAt: 1, _id: 1 })
          .lean();

        let uncompactedCount = 0;
        for (const entry of incrementalLogs) {
          const bytes = toUint8Array(entry.update);
          if (bytes) {
            Y.applyUpdate(ydoc, bytes, 'db-replay');
            uncompactedCount += entry.updateCount || 1;
          }
        }

        // Replay short-lived Redis WAL to cover any in-flight updates on peer instances
        // that haven't hit their 1.5s MongoDB flush yet (idempotent Yjs merge)
        const walUpdates = await this.bus.readWal(docId, docEpoch);
        for (const walBytes of walUpdates) {
          const bytes = toUint8Array(walBytes);
          if (bytes) {
            Y.applyUpdate(ydoc, bytes, 'redis-wal-replay');
          }
        }

        const room = {
          ydoc,
          yText,
          title: doc.title ?? 'Untitled Document',
          versionNumber: doc.currentVersionNumber ?? 1,
          docEpoch,
          pendingUpdates: [],
          uncompactedCount,
          flushing: false,
          compacting: false,
          flushTimer: null,
          lastEditedBy: doc.lastEditedBy ? doc.lastEditedBy.toString() : null,
          users: new Map(),
        };

        this.rooms.set(docId, room);
        return room;
      } finally {
        this.loadingRooms.delete(docId);
      }
    })();

    this.loadingRooms.set(docId, loadPromise);
    return loadPromise;
  }

  async joinRoom(docId, socketId, userInfo) {
    const room = await this.loadRoom(docId);
    if (!room) return null;

    room.users.set(socketId, {
      socketId,
      userId: userInfo.userId,
      name: userInfo.name,
      email: userInfo.email,
      avatarColor: userInfo.avatarColor,
      role: userInfo.role,
      cursor: { line: 1, column: 1, offset: 0 },
      selection: null,
      isTyping: false,
      joinedAt: Date.now(),
    });

    return room;
  }

  async leaveRoom(docId, socketId) {
    const room = this.rooms.get(docId);
    if (!room) return null;

    const removedUser = room.users.get(socketId) || null;
    room.users.delete(socketId);

    if (room.users.size === 0) {
      if (room.flushTimer) {
        clearTimeout(room.flushTimer);
        room.flushTimer = null;
      }
      try {
        await this.flushPendingUpdates(docId, room);
        if (room.uncompactedCount > 0) {
          await this.compactRoom(docId, room, { createVersionSnapshot: false });
        }
      } catch (err) {
        console.error(`[CollabStore] Failed flushing/compacting room ${docId} on close:`, err);
      }
      // Only destroy if nobody re-joined while async flush was running
      if (room.users.size === 0 && this.rooms.get(docId) === room) {
        room.ydoc.destroy();
        this.rooms.delete(docId);
      }
    }

    return removedUser;
  }

  destroyDeletedRoom(docId) {
    const room = this.rooms.get(docId);
    if (!room) return;
    if (room.flushTimer) {
      clearTimeout(room.flushTimer);
      room.flushTimer = null;
    }
    room.pendingUpdates = [];
    room.users.clear();
    room.ydoc.destroy();
    this.rooms.delete(docId);
  }

  getActiveUsers(docId) {
    const room = this.rooms.get(docId);
    if (!room) return [];
    return Array.from(room.users.values());
  }

  getUserRoleInRoom(docId, socketId) {
    const room = this.rooms.get(docId);
    if (!room) return null;
    return room.users.get(socketId)?.role || null;
  }

  updateMemberRole(docId, userId, newRole) {
    const room = this.rooms.get(docId);
    if (!room) return;
    for (const user of room.users.values()) {
      if (user.userId === userId) {
        user.role = newRole;
        if (newRole === 'viewer') {
          user.isTyping = false;
        }
      }
    }
  }

  removeMember(docId, userId) {
    const room = this.rooms.get(docId);
    if (!room) return;
    for (const [sockId, user] of room.users.entries()) {
      if (user.userId === userId) {
        room.users.delete(sockId);
      }
    }
  }

  /**
   * Ephemeral awareness update — kept strictly in memory, NEVER persisted to MongoDB.
   */
  updateAwareness(docId, socketId, { cursor, selection, isTyping } = {}) {
    const room = this.rooms.get(docId);
    if (!room) return null;
    const user = room.users.get(socketId);
    if (!user) return null;

    if (cursor) {
      user.cursor = {
        line: Number(cursor.line) || 1,
        column: Number(cursor.column) || 1,
        offset: Number(cursor.offset) || 0,
      };
    }
    if (selection !== undefined) {
      user.selection = selection;
    }
    if (typeof isTyping === 'boolean') {
      user.isTyping = isTyping;
    }
    return user;
  }

  getLatestContent(docId) {
    const room = this.rooms.get(docId);
    if (!room) return null;
    return {
      title: room.title,
      content: room.yText.toString(),
      versionNumber: room.versionNumber,
      docEpoch: room.docEpoch,
    };
  }

  getStateVector(docId) {
    const room = this.rooms.get(docId);
    if (!room) return null;
    return Buffer.from(Y.encodeStateVector(room.ydoc));
  }

  getFullState(docId) {
    const room = this.rooms.get(docId);
    if (!room) return null;
    return Buffer.from(Y.encodeStateAsUpdate(room.ydoc));
  }

  getEncodedStateDiff(docId, clientStateVector = null) {
    const room = this.rooms.get(docId);
    if (!room) return null;
    const sv = toUint8Array(clientStateVector);
    const update = sv ? Y.encodeStateAsUpdate(room.ydoc, sv) : Y.encodeStateAsUpdate(room.ydoc);
    return Buffer.from(update);
  }

  /**
   * Applies a durable CRDT update from a local client socket.
   * Buffers binary updates for incremental MongoDB append (no full-text write per keystroke).
   */
  applyCrdtUpdate(docId, { update, userId }) {
    const room = this.rooms.get(docId);
    if (!room) return null;

    const bytes = toUint8Array(update);
    if (!bytes) return null;

    Y.applyUpdate(room.ydoc, bytes, 'client');
    room.pendingUpdates.push(bytes);
    room.lastEditedBy = userId || room.lastEditedBy;

    if (room.pendingUpdates.length >= MAX_BATCH_BEFORE_IMMEDIATE_FLUSH) {
      if (room.flushTimer) {
        clearTimeout(room.flushTimer);
        room.flushTimer = null;
      }
      this.flushPendingUpdates(docId, room).catch((err) => {
        console.error(`[CollabStore] Immediate batch flush failed for doc ${docId}:`, err);
      });
    } else if (!room.flushTimer) {
      room.flushTimer = setTimeout(() => {
        room.flushTimer = null;
        this.flushPendingUpdates(docId, room).catch((err) => {
          console.error(`[CollabStore] Debounced flush failed for doc ${docId}:`, err);
        });
      }, this.updateFlushMs);
    }

    return {
      update: bytes,
      content: room.yText.toString(),
      docEpoch: room.docEpoch,
    };
  }

  /**
   * Applies a CRDT update received from a peer backend instance via Redis Pub/Sub.
   * Does NOT re-queue for MongoDB persistence (the originating instance persists it).
   */
  applyRemoteInstanceUpdate(docId, updateBytes, userId = null) {
    const room = this.rooms.get(docId);
    if (!room) return false;

    const bytes = toUint8Array(updateBytes);
    if (!bytes) return false;

    Y.applyUpdate(room.ydoc, bytes, 'redis-sync');
    if (userId) {
      room.lastEditedBy = userId;
    }
    return true;
  }

  /**
   * Flushes accumulated incremental Yjs binary updates as a single merged entry in `document_updates`.
   * Triggers snapshot compaction once `uncompactedCount` reaches `compactionThreshold`.
   */
  async flushPendingUpdates(docId, room = this.rooms.get(docId)) {
    if (!room || room.pendingUpdates.length === 0) return null;

    const batch = room.pendingUpdates.splice(0);
    const batchCount = batch.length;
    const merged = batch.length === 1 ? batch[0] : Y.mergeUpdates(batch);

    await DocumentUpdate.create({
      documentId: docId,
      epoch: room.docEpoch,
      update: Buffer.from(merged),
      updateCount: batchCount,
      createdBy: room.lastEditedBy || null,
    });

    room.uncompactedCount += batchCount;

    await Document.findByIdAndUpdate(docId, {
      $inc: { pendingUpdateCount: batchCount },
      $set: {
        ...(room.lastEditedBy ? { lastEditedBy: room.lastEditedBy } : {}),
        updatedAt: new Date(),
      },
    });

    if (room.uncompactedCount >= this.compactionThreshold) {
      await this.compactRoom(docId, room, {
        createVersionSnapshot: true,
        label: 'Auto-Compaction',
        type: 'compaction',
        userId: room.lastEditedBy,
      });
    }

    return { flushedCount: batchCount };
  }

  /**
   * Compacts accumulated incremental CRDT updates into `Document.latestSnapshot` + `content`,
   * prunes compacted `document_updates` rows, and optionally records a `DocumentVersion` snapshot.
   */
  async compactRoom(
    docId,
    room = this.rooms.get(docId),
    {
      createVersionSnapshot = false,
      label = 'Auto-Compaction',
      type = 'compaction',
      userId = null,
    } = {}
  ) {
    if (!room || room.compacting) return null;
    room.compacting = true;

    try {
      const cutoff = new Date();
      const snapshot = Buffer.from(Y.encodeStateAsUpdate(room.ydoc));
      const text = room.yText.toString();
      const actorId = userId || room.lastEditedBy;

      const updateFields = {
        latestSnapshot: snapshot,
        crdtState: snapshot,
        content: text,
        title: room.title,
        pendingUpdateCount: 0,
        ...(actorId ? { lastEditedBy: actorId } : {}),
      };

      let createdVersion = null;
      if (createVersionSnapshot && actorId) {
        room.versionNumber += 1;
        updateFields.currentVersionNumber = room.versionNumber;

        createdVersion = await DocumentVersion.create({
          document: docId,
          versionNumber: room.versionNumber,
          label,
          type,
          title: room.title,
          content: text,
          snapshot,
          docEpoch: room.docEpoch,
          createdBy: actorId,
        });
      }

      await Document.findByIdAndUpdate(docId, updateFields);

      await DocumentUpdate.deleteMany({
        documentId: docId,
        epoch: room.docEpoch,
        createdAt: { $lte: cutoff },
      });

      await this.bus.clearWal(docId, room.docEpoch);
      room.uncompactedCount = 0;
      this.metrics.recordCompaction();

      return { snapshot, createdVersion };
    } finally {
      room.compacting = false;
    }
  }

  async applyTitleUpdate(docId, { title, userId }) {
    const room = this.rooms.get(docId);
    const trimmed = (title || '').trim() || 'Untitled Document';
    if (room) {
      room.title = trimmed;
      room.lastEditedBy = userId;
    }

    await Document.findByIdAndUpdate(docId, {
      title: trimmed,
      lastEditedBy: userId,
    });

    return trimmed;
  }

  applyRemoteInstanceTitle(docId, title) {
    const room = this.rooms.get(docId);
    if (!room) return;
    room.title = (title || '').trim() || 'Untitled Document';
  }

  /**
   * Synchronizes an external REST update (CRDT-safe Admin rollback, PATCH /documents/:id,
   * or manual checkpoint) into the Y.Doc so all connected clients across all instances
   * converge cleanly via an atomic CRDT transaction.
   */
  async applyExternalContentUpdate(
    docId,
    { title, content, versionNumber, userId, origin = 'external', compact = true }
  ) {
    const room = this.rooms.get(docId);

    if (room) {
      if (room.flushTimer) {
        clearTimeout(room.flushTimer);
        room.flushTimer = null;
      }

      if (room.pendingUpdates.length > 0) {
        await this.flushPendingUpdates(docId, room);
      }

      if (typeof title === 'string') {
        room.title = title;
      }
      if (typeof versionNumber === 'number') {
        room.versionNumber = versionNumber;
      }
      if (userId) {
        room.lastEditedBy = userId;
      }

      let yjsUpdate = null;
      if (typeof content === 'string') {
        yjsUpdate = replaceYTextContent(room.ydoc, content, origin);
      }

      const snapshot = Buffer.from(Y.encodeStateAsUpdate(room.ydoc));

      if (compact) {
        await DocumentUpdate.deleteMany({ documentId: docId, epoch: room.docEpoch });
        await this.bus.clearWal(docId, room.docEpoch);
        room.uncompactedCount = 0;
      }

      return {
        crdtState: snapshot,
        yjsUpdate,
        docEpoch: room.docEpoch,
      };
    }

    // Room is not loaded on this instance — hydrate a temporary Y.Doc from MongoDB + WAL
    // so we STILL generate the real CRDT delta `yjsUpdate` for clients on peer instances!
    const doc = await Document.findById(docId)
      .select('+latestSnapshot +crdtState content docEpoch')
      .lean();
    const docEpoch = doc?.docEpoch || 1;
    const ydoc = new Y.Doc();

    try {
      const baseBytes = toUint8Array(doc?.latestSnapshot) || toUint8Array(doc?.crdtState);
      if (baseBytes) {
        Y.applyUpdate(ydoc, baseBytes, 'db-load');
      } else if (doc?.content) {
        ydoc.getText('content').insert(0, doc.content);
      }

      const incrementalLogs = await DocumentUpdate.find({
        documentId: docId,
        epoch: docEpoch,
      })
        .sort({ createdAt: 1, _id: 1 })
        .lean();

      for (const entry of incrementalLogs) {
        const bytes = toUint8Array(entry.update);
        if (bytes) {
          Y.applyUpdate(ydoc, bytes, 'db-replay');
        }
      }

      const walUpdates = await this.bus.readWal(docId, docEpoch);
      for (const walBytes of walUpdates) {
        const bytes = toUint8Array(walBytes);
        if (bytes) {
          Y.applyUpdate(ydoc, bytes, 'redis-wal-replay');
        }
      }

      let yjsUpdate = null;
      if (typeof content === 'string') {
        yjsUpdate = replaceYTextContent(ydoc, content, origin);
      }

      const snapshot = Buffer.from(Y.encodeStateAsUpdate(ydoc));

      if (compact) {
        await DocumentUpdate.deleteMany({ documentId: docId, epoch: docEpoch });
        await this.bus.clearWal(docId, docEpoch);
      }

      return {
        crdtState: snapshot,
        yjsUpdate,
        docEpoch,
      };
    } finally {
      ydoc.destroy();
    }
  }

  applyRemoteInstanceRollback(docId, { title, versionNumber, docEpoch, yjsUpdate }) {
    const room = this.rooms.get(docId);
    if (!room) return;

    if (typeof title === 'string') {
      room.title = title;
    }
    if (typeof versionNumber === 'number') {
      room.versionNumber = versionNumber;
    }
    if (typeof docEpoch === 'number') {
      room.docEpoch = docEpoch;
    }

    const bytes = toUint8Array(yjsUpdate);
    if (bytes) {
      Y.applyUpdate(room.ydoc, bytes, 'redis-rollback');
    }
  }

  getStats() {
    let totalLocalRoomSockets = 0;
    for (const room of this.rooms.values()) {
      totalLocalRoomSockets += room.users.size;
    }
    return {
      activeRooms: this.rooms.size,
      totalLocalRoomSockets,
    };
  }

  async flushAll() {
    const tasks = [];
    for (const [docId, room] of this.rooms.entries()) {
      if (room.flushTimer) {
        clearTimeout(room.flushTimer);
        room.flushTimer = null;
      }
      tasks.push(
        (async () => {
          try {
            await this.flushPendingUpdates(docId, room);
            if (room.uncompactedCount > 0) {
              await this.compactRoom(docId, room, { createVersionSnapshot: false });
            }
          } catch (err) {
            console.error(`[CollabStore] Error flushing doc ${docId}:`, err);
          }
        })()
      );
    }
    await Promise.all(tasks);
  }
}

const collaborationStore = new CollaborationStore();
export default collaborationStore;

import Document from '../models/Document.js';
import DocumentVersion from '../models/DocumentVersion.js';

const SAVE_DEBOUNCE_MS = 1500;
const AUTO_SNAPSHOT_INTERVAL_MS = 2 * 60 * 1000; // 2 minutes

class CollaborationStore {
  constructor() {
    /**
     * Map<docId, {
     *   content: string,
     *   title: string,
     *   versionNumber: number,
     *   dirty: boolean,
     *   lastSavedContent: string,
     *   lastAutoSnapshotAt: number,
     *   lastEditedBy: string | null,
     *   saveTimer: NodeJS.Timeout | null,
     *   users: Map<socketId, {
     *     socketId: string,
     *     userId: string,
     *     name: string,
     *     email: string,
     *     avatarColor: string,
     *     role: string,
     *     cursor: { line: number, column: number, offset: number },
     *     isTyping: boolean,
     *     joinedAt: number
     *   }>
     * }>
     */
    this.rooms = new Map();
  }

  async loadRoom(docId) {
    const existing = this.rooms.get(docId);
    if (existing) {
      return existing;
    }

    const doc = await Document.findById(docId).lean();
    if (!doc) {
      return null;
    }

    const room = {
      content: doc.content ?? '',
      title: doc.title ?? 'Untitled Document',
      versionNumber: doc.currentVersionNumber ?? 1,
      dirty: false,
      lastSavedContent: doc.content ?? '',
      lastSnapshotContent: doc.content ?? '',
      lastAutoSnapshotAt: Date.now(),
      lastEditedBy: doc.lastEditedBy ? doc.lastEditedBy.toString() : null,
      saveTimer: null,
      users: new Map(),
    };

    this.rooms.set(docId, room);
    return room;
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
      if (room.saveTimer) {
        clearTimeout(room.saveTimer);
        room.saveTimer = null;
      }
      if (room.dirty) {
        await this.persistRoom(docId, room);
      }
      this.rooms.delete(docId);
    }

    return removedUser;
  }

  getActiveUsers(docId) {
    const room = this.rooms.get(docId);
    if (!room) return [];
    return Array.from(room.users.values());
  }

  getLatestContent(docId) {
    const room = this.rooms.get(docId);
    if (!room) return null;
    return {
      title: room.title,
      content: room.content,
      versionNumber: room.versionNumber,
    };
  }

  applyEdit(docId, { content, userId }) {
    const room = this.rooms.get(docId);
    if (!room) return null;

    room.content = content;
    room.dirty = true;
    room.lastEditedBy = userId;

    if (room.saveTimer) {
      clearTimeout(room.saveTimer);
    }

    room.saveTimer = setTimeout(() => {
      room.saveTimer = null;
      this.persistRoom(docId, room).catch((err) => {
        console.error(`[CollabStore] Failed debounced save for doc ${docId}:`, err);
      });
    }, SAVE_DEBOUNCE_MS);

    return room;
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

  updateCursor(docId, socketId, cursor) {
    const room = this.rooms.get(docId);
    if (!room) return null;
    const user = room.users.get(socketId);
    if (!user) return null;

    user.cursor = {
      line: Number(cursor?.line) || 1,
      column: Number(cursor?.column) || 1,
      offset: Number(cursor?.offset) || 0,
    };
    return user;
  }

  updateTyping(docId, socketId, isTyping) {
    const room = this.rooms.get(docId);
    if (!room) return null;
    const user = room.users.get(socketId);
    if (!user) return null;
    user.isTyping = Boolean(isTyping);
    return user;
  }

  syncExternalUpdate(docId, { title, content, versionNumber }) {
    const room = this.rooms.get(docId);
    if (!room) return;

    if (room.saveTimer) {
      clearTimeout(room.saveTimer);
      room.saveTimer = null;
    }

    if (typeof title === 'string') {
      room.title = title;
    }
    if (typeof content === 'string') {
      room.content = content;
      room.lastSavedContent = content;
      room.lastSnapshotContent = content;
    }
    if (typeof versionNumber === 'number') {
      room.versionNumber = versionNumber;
    }
    room.dirty = false;
    room.lastAutoSnapshotAt = Date.now();
  }

  async persistRoom(docId, room) {
    if (!room || !room.dirty) return null;

    const now = Date.now();
    const shouldAutoSnapshot =
      now - room.lastAutoSnapshotAt >= AUTO_SNAPSHOT_INTERVAL_MS &&
      room.content !== room.lastSnapshotContent;

    const updatePayload = {
      content: room.content,
      title: room.title,
      ...(room.lastEditedBy ? { lastEditedBy: room.lastEditedBy } : {}),
    };

    let createdVersion = null;
    if (shouldAutoSnapshot && room.lastEditedBy) {
      room.versionNumber += 1;
      updatePayload.currentVersionNumber = room.versionNumber;
      room.lastAutoSnapshotAt = now;
      room.lastSnapshotContent = room.content;

      createdVersion = await DocumentVersion.create({
        document: docId,
        versionNumber: room.versionNumber,
        label: 'Auto-saved snapshot',
        type: 'auto',
        title: room.title,
        content: room.content,
        createdBy: room.lastEditedBy,
      });
    }

    await Document.findByIdAndUpdate(docId, updatePayload);
    room.lastSavedContent = room.content;
    room.dirty = false;

    return { savedAt: new Date(), createdVersion };
  }

  async flushAll() {
    const tasks = [];
    for (const [docId, room] of this.rooms.entries()) {
      if (room.saveTimer) {
        clearTimeout(room.saveTimer);
        room.saveTimer = null;
      }
      if (room.dirty) {
        tasks.push(
          this.persistRoom(docId, room).catch((err) => {
            console.error(`[CollabStore] Error flushing doc ${docId}:`, err);
          })
        );
      }
    }
    await Promise.all(tasks);
  }
}

const collaborationStore = new CollaborationStore();
export default collaborationStore;

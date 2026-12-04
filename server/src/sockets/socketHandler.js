import jwt from 'jsonwebtoken';
import env from '../config/env.js';
import User from '../models/User.js';
import Document from '../models/Document.js';
import { canEdit, canView, getDocumentRole, isAdmin } from '../utils/permissions.js';
import defaultStore from '../services/collaborationStore.js';
import defaultBus from '../services/redisBus.js';
import defaultMetrics from '../services/metricsService.js';

const AWARENESS_MIN_INTERVAL_MS = 50;
const PRESENCE_BROADCAST_DEBOUNCE_MS = 35;

/**
 * Queries all active sockets in a document room across ALL backend instances
 * via Socket.io's adapter (`fetchSockets`), producing a consistent collaborator
 * presence list even in horizontally scaled multi-node deployments.
 */
async function getRoomActiveUsers(io, docId) {
  try {
    const sockets = await io.in(`doc:${docId}`).fetchSockets();
    return sockets
      .filter((s) => s.data?.user)
      .map((s) => {
        const aw = s.data.awarenessByDoc?.[docId] || {};
        return {
          socketId: s.id,
          userId: s.data.user.id,
          name: s.data.user.name,
          email: s.data.user.email,
          avatarColor: s.data.user.avatarColor,
          role: s.data.rolesByDoc?.[docId] || 'viewer',
          cursor: aw.cursor || { line: 1, column: 1, offset: 0 },
          selection: aw.selection || null,
          isTyping: Boolean(aw.isTyping),
        };
      });
  } catch (err) {
    console.error(`[Socket] fetchSockets failed for doc:${docId}:`, err.message);
    return [];
  }
}

/**
 * Registers all Socket.io authentication, CRDT sync, RBAC enforcement,
 * and decoupled ephemeral awareness handlers on `io`.
 *
 * Returns control-event handlers to be wired into `redisBus` for cross-instance
 * Kick, Restrict, Rollback, Title, and Delete propagation.
 */
export function registerSocketHandlers(
  io,
  { store = defaultStore, bus = defaultBus, metrics = defaultMetrics } = {}
) {
  const presenceTimers = new Map();

  const schedulePresenceBroadcast = (docId) => {
    if (presenceTimers.has(docId)) return;
    const timer = setTimeout(async () => {
      presenceTimers.delete(docId);
      try {
        const users = await getRoomActiveUsers(io, docId);
        io.to(`doc:${docId}`).emit('presence:update', { documentId: docId, users });
      } catch {
        // Ignore broadcasts during server shutdown after adapter closes
      }
    }, PRESENCE_BROADCAST_DEBOUNCE_MS);
    presenceTimers.set(docId, timer);
  };

  io.engine?.on('close', () => {
    for (const timer of presenceTimers.values()) {
      clearTimeout(timer);
    }
    presenceTimers.clear();
  });

  // JWT authentication middleware on WebSocket handshake
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) {
        return next(new Error('Authentication token missing.'));
      }

      const decoded = jwt.verify(token, env.jwtSecret);
      const user = await User.findById(decoded.sub).select('-passwordHash').lean();
      if (!user) {
        return next(new Error('User not found.'));
      }

      const safeUser = {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        avatarColor: user.avatarColor,
      };

      socket.user = safeUser;
      // Plain JSON-serializable objects on socket.data so fetchSockets() works across Redis Adapter
      socket.data.user = safeUser;
      socket.data.rolesByDoc = {};
      socket.data.awarenessByDoc = {};
      socket.data.joinedDocs = [];
      next();
    } catch {
      next(new Error('Invalid or expired session token.'));
    }
  });

  // Control handlers executed locally on EVERY instance via RedisBus
  const controlHandlers = {
    async onRoleUpdated({ docId, userId, role }) {
      store.updateMemberRole(docId, userId, role);

      const localRoomSockets = io.sockets.adapter.rooms.get(`doc:${docId}`);
      if (localRoomSockets) {
        for (const socketId of localRoomSockets) {
          const sock = io.sockets.sockets.get(socketId);
          if (sock && sock.user?.id === userId) {
            sock.data.rolesByDoc[docId] = role;
            if (role === 'viewer' && sock.data.awarenessByDoc[docId]) {
              sock.data.awarenessByDoc[docId].isTyping = false;
            }
            sock.emit('doc:permission-updated', {
              documentId: docId,
              userId,
              role,
            });
          }
        }
      }

      schedulePresenceBroadcast(docId);
    },

    async onKick({ docId, userId, reason }) {
      store.removeMember(docId, userId);

      const localRoomSockets = io.sockets.adapter.rooms.get(`doc:${docId}`);
      if (localRoomSockets) {
        for (const socketId of Array.from(localRoomSockets)) {
          const sock = io.sockets.sockets.get(socketId);
          if (sock && sock.user?.id === userId) {
            // 1. Immediately notify target socket of forced revocation
            sock.emit('doc:access-revoked', {
              documentId: docId,
              userId,
              reason: reason || 'Your access to this document was revoked by the admin.',
            });

            // 2. Force-leave the Socket.io room so they NEVER receive another update
            await sock.leave(`doc:${docId}`);
            sock.joinedDocs?.delete(docId);
            sock.data.joinedDocs = (sock.data.joinedDocs || []).filter((id) => id !== docId);
            delete sock.data.rolesByDoc[docId];
            delete sock.data.awarenessByDoc[docId];

            // 3. Remove kicked user's awareness/cursor state for remaining collaborators
            io.to(`doc:${docId}`).emit('awareness:remove', {
              documentId: docId,
              socketId: sock.id,
              userId,
            });
          }
        }
      }

      schedulePresenceBroadcast(docId);
    },

    async onDocDeleted({ docId }) {
      const localRoomSockets = io.sockets.adapter.rooms.get(`doc:${docId}`);
      if (localRoomSockets) {
        for (const socketId of Array.from(localRoomSockets)) {
          const sock = io.sockets.sockets.get(socketId);
          if (sock) {
            sock.emit('doc:deleted', { documentId: docId });
            await sock.leave(`doc:${docId}`);
            sock.joinedDocs?.delete(docId);
            sock.data.joinedDocs = (sock.data.joinedDocs || []).filter((id) => id !== docId);
            delete sock.data.rolesByDoc[docId];
            delete sock.data.awarenessByDoc[docId];
          }
        }
      }
      store.destroyDeletedRoom(docId);
    },

    onRemoteRollback({ docId, title, versionNumber, docEpoch, yjsUpdateBase64 }) {
      const yjsUpdate = yjsUpdateBase64 ? Buffer.from(yjsUpdateBase64, 'base64') : null;
      store.applyRemoteInstanceRollback(docId, {
        title,
        versionNumber,
        docEpoch,
        yjsUpdate,
      });
    },

    onRemoteTitleUpdated({ docId, title }) {
      store.applyRemoteInstanceTitle(docId, title);
    },
  };

  const handleControlEvent = async (event) => {
    if (!event?.type) return;
    switch (event.type) {
      case 'role-updated':
        await controlHandlers.onRoleUpdated(event);
        break;
      case 'kick':
        await controlHandlers.onKick(event);
        break;
      case 'doc-deleted':
        await controlHandlers.onDocDeleted(event);
        break;
      case 'rollback':
        controlHandlers.onRemoteRollback(event);
        break;
      case 'title-updated':
        controlHandlers.onRemoteTitleUpdated(event);
        break;
      default:
        break;
    }
  };

  io.on('connection', (socket) => {
    const joinedDocs = new Set();
    socket.joinedDocs = joinedDocs;
    let lastAwarenessAt = 0;
    let lastTypingState = false;

    const leaveDocRoom = async (docId) => {
      if (!docId || !joinedDocs.has(docId)) return;
      joinedDocs.delete(docId);
      socket.data.joinedDocs = Array.from(joinedDocs);
      delete socket.data.rolesByDoc[docId];
      delete socket.data.awarenessByDoc[docId];

      await socket.leave(`doc:${docId}`);
      await store.leaveRoom(docId, socket.id);

      io.to(`doc:${docId}`).emit('awareness:remove', {
        documentId: docId,
        socketId: socket.id,
        userId: socket.user.id,
      });
      schedulePresenceBroadcast(docId);
    };

    const forceEjectFromRoom = async (docId, reason) => {
      joinedDocs.delete(docId);
      socket.data.joinedDocs = Array.from(joinedDocs);
      delete socket.data.rolesByDoc[docId];
      delete socket.data.awarenessByDoc[docId];

      socket.emit('doc:access-revoked', {
        documentId: docId,
        userId: socket.user.id,
        reason,
      });

      await socket.leave(`doc:${docId}`);
      await store.leaveRoom(docId, socket.id);

      io.to(`doc:${docId}`).emit('awareness:remove', {
        documentId: docId,
        socketId: socket.id,
        userId: socket.user.id,
      });
      schedulePresenceBroadcast(docId);
    };

    socket.on('doc:join', async ({ documentId, stateVector } = {}) => {
      try {
        if (!documentId) return;
        const doc = await Document.findById(documentId).lean();
        if (!doc) {
          socket.emit('doc:error', { code: 'NOT_FOUND', message: 'Document not found.' });
          return;
        }

        const role = getDocumentRole(doc, socket.user.id);
        if (!canView(role)) {
          socket.emit('doc:access-revoked', {
            documentId,
            userId: socket.user.id,
            reason: 'You do not have access to this document.',
          });
          return;
        }

        // Leave any previous document rooms on this socket
        for (const prevDocId of Array.from(joinedDocs)) {
          if (prevDocId !== documentId) {
            await leaveDocRoom(prevDocId);
          }
        }

        const room = await store.joinRoom(documentId, socket.id, {
          userId: socket.user.id,
          name: socket.user.name,
          email: socket.user.email,
          avatarColor: socket.user.avatarColor,
          role,
        });

        if (!room) {
          socket.emit('doc:error', { code: 'LOAD_FAILED', message: 'Unable to load document room.' });
          return;
        }

        joinedDocs.add(documentId);
        socket.data.joinedDocs = Array.from(joinedDocs);
        socket.data.rolesByDoc[documentId] = role;
        socket.data.awarenessByDoc[documentId] = {
          cursor: { line: 1, column: 1, offset: 0 },
          selection: null,
          isTyping: false,
        };

        await socket.join(`doc:${documentId}`);

        const activeUsers = await getRoomActiveUsers(io, documentId);
        const serverStateVector = store.getStateVector(documentId);

        // Editors/Admins receive only missing delta computed from their stateVector.
        // Viewers receive authoritative full state so any unaccepted offline edits
        // made prior to a downgrade can be cleanly discarded on the client.
        const yjsUpdate = canEdit(role)
          ? store.getEncodedStateDiff(documentId, stateVector)
          : store.getFullState(documentId);

        socket.emit('doc:joined', {
          documentId,
          title: room.title,
          content: room.yText.toString(),
          versionNumber: room.versionNumber,
          docEpoch: room.docEpoch,
          role,
          users: activeUsers,
          yjsUpdate,
          serverStateVector,
        });

        schedulePresenceBroadcast(documentId);
      } catch (err) {
        console.error('[Socket doc:join]', err);
        socket.emit('doc:error', { code: 'JOIN_FAILED', message: 'Failed to join document room.' });
      }
    });

    socket.on('doc:leave', async ({ documentId } = {}) => {
      await leaveDocRoom(documentId);
    });

    /**
     * Durable CRDT binary update handler (`doc:update`, with legacy `doc:yjs-update` alias).
     * Strictly enforces document-scoped RBAC before applying, persisting, or broadcasting.
     */
    const handleDocUpdate = async ({ documentId, update } = {}) => {
      try {
        if (!documentId || !update) return;

        // Verify socket is genuinely in this room
        if (!joinedDocs.has(documentId) || !socket.rooms.has(`doc:${documentId}`)) {
          const doc = await Document.findById(documentId).select('owner collaborators').lean();
          const dbRole = getDocumentRole(doc, socket.user.id);
          if (!canView(dbRole)) {
            socket.emit('doc:access-revoked', {
              documentId,
              userId: socket.user.id,
              reason: 'You are not authorized to access this document.',
            });
          } else {
            socket.emit('doc:update-rejected', {
              documentId,
              code: 'NOT_IN_ROOM',
              message: 'You must join the document room before sending updates.',
              role: dbRole,
            });
          }
          return;
        }

        let role = socket.data.rolesByDoc[documentId] ?? store.getUserRoleInRoom(documentId, socket.id);
        if (!role) {
          const doc = await Document.findById(documentId).select('owner collaborators').lean();
          role = getDocumentRole(doc, socket.user.id);
          if (role) {
            socket.data.rolesByDoc[documentId] = role;
          }
        }

        if (!role) {
          await forceEjectFromRoom(documentId, 'Your access to this document was revoked.');
          return;
        }

        if (!canEdit(role)) {
          // Drop update immediately — never apply to Y.Doc, never persist, never broadcast
          metrics.recordRbacRejected();
          socket.emit('doc:update-rejected', {
            documentId,
            code: 'FORBIDDEN_READ_ONLY',
            message: 'Read-only viewers cannot edit this document.',
            role: 'viewer',
            authoritativeState: store.getFullState(documentId),
          });
          return;
        }

        const applied = store.applyCrdtUpdate(documentId, {
          update,
          userId: socket.user.id,
        });
        if (!applied) return;

        metrics.recordUpdate();

        // Sync binary update to peer backend instances' in-memory Y.Docs via Redis Pub/Sub
        bus.publishCrdtUpdate(documentId, applied.update, socket.user.id, applied.docEpoch);

        // Broadcast raw binary Buffer to all other clients in room (across all instances via Redis Adapter)
        socket.to(`doc:${documentId}`).emit('doc:update', {
          documentId,
          update: Buffer.from(applied.update),
          editedBy: {
            id: socket.user.id,
            name: socket.user.name,
            avatarColor: socket.user.avatarColor,
          },
          socketId: socket.id,
          updatedAt: Date.now(),
        });
      } catch (err) {
        console.error('[Socket doc:update]', err);
      }
    };

    socket.on('doc:update', handleDocUpdate);
    socket.on('doc:yjs-update', handleDocUpdate);

    socket.on('doc:title', async ({ documentId, title } = {}) => {
      try {
        if (!documentId || typeof title !== 'string') return;
        if (!joinedDocs.has(documentId) || !socket.rooms.has(`doc:${documentId}`)) return;

        let role = socket.data.rolesByDoc[documentId] ?? store.getUserRoleInRoom(documentId, socket.id);
        if (!role) {
          const doc = await Document.findById(documentId).select('owner collaborators').lean();
          role = getDocumentRole(doc, socket.user.id);
        }

        if (!isAdmin(role)) {
          socket.emit('doc:error', {
            code: 'FORBIDDEN_ADMIN_ONLY',
            message: 'Only a document admin can rename this document.',
          });
          return;
        }

        const updatedTitle = await store.applyTitleUpdate(documentId, {
          title,
          userId: socket.user.id,
        });

        await bus.publishControl(
          {
            type: 'title-updated',
            docId: documentId,
            title: updatedTitle,
          },
          { executeLocally: false }
        );

        socket.to(`doc:${documentId}`).emit('doc:title-updated', {
          documentId,
          title: updatedTitle,
          updatedBy: {
            id: socket.user.id,
            name: socket.user.name,
          },
        });
      } catch (err) {
        console.error('[Socket doc:title]', err);
      }
    });

    /**
     * Ephemeral awareness channel (cursor, text selection, typing state).
     * Completely decoupled from durable CRDT updates, server-side throttled,
     * and NEVER written to MongoDB.
     */
    socket.on('awareness:update', ({ documentId, cursor, selection, isTyping } = {}) => {
      if (!documentId || !joinedDocs.has(documentId) || !socket.rooms.has(`doc:${documentId}`)) {
        return;
      }

      const now = Date.now();
      const nextTyping = typeof isTyping === 'boolean' ? isTyping : lastTypingState;
      const typingChanged = nextTyping !== lastTypingState;

      // Throttle rapid cursor/selection bursts unless typing state explicitly changed
      if (!typingChanged && now - lastAwarenessAt < AWARENESS_MIN_INTERVAL_MS) {
        return;
      }

      lastAwarenessAt = now;
      lastTypingState = nextTyping;

      const role = socket.data.rolesByDoc[documentId] || 'viewer';
      // Viewers cannot broadcast typing indicators
      const safeTyping = canEdit(role) ? nextTyping : false;

      const normalizedCursor = cursor
        ? {
          line: Number(cursor.line) || 1,
          column: Number(cursor.column) || 1,
          offset: Number(cursor.offset) || 0,
        }
        : socket.data.awarenessByDoc[documentId]?.cursor || { line: 1, column: 1, offset: 0 };

      const normalizedSelection = selection
        ? {
          start: Number(selection.start) || 0,
          end: Number(selection.end) || 0,
        }
        : null;

      socket.data.awarenessByDoc[documentId] = {
        cursor: normalizedCursor,
        selection: normalizedSelection,
        isTyping: safeTyping,
      };

      store.updateAwareness(documentId, socket.id, {
        cursor: normalizedCursor,
        selection: normalizedSelection,
        isTyping: safeTyping,
      });

      metrics.recordAwareness();

      socket.to(`doc:${documentId}`).emit('awareness:update', {
        documentId,
        socketId: socket.id,
        userId: socket.user.id,
        name: socket.user.name,
        avatarColor: socket.user.avatarColor,
        role,
        cursor: normalizedCursor,
        selection: normalizedSelection,
        isTyping: safeTyping,
      });
    });

    socket.on('disconnect', async () => {
      for (const docId of Array.from(joinedDocs)) {
        await leaveDocRoom(docId);
      }
    });
  });

  return {
    ...controlHandlers,
    handleControlEvent,
  };
}

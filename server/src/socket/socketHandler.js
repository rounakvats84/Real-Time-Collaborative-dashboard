import jwt from 'jsonwebtoken';
import env from '../config/env.js';
import User from '../models/User.js';
import Document from '../models/Document.js';
import { canEdit, canView, getDocumentRole } from '../utils/permissions.js';
import collaborationStore from '../services/collaborationStore.js';

export function registerSocketHandlers(io) {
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

      socket.user = {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        avatarColor: user.avatarColor,
      };
      next();
    } catch {
      next(new Error('Invalid or expired session token.'));
    }
  });

  io.on('connection', (socket) => {
    const joinedDocs = new Set();

    const leaveDocRoom = async (docId) => {
      if (!docId || !joinedDocs.has(docId)) return;
      joinedDocs.delete(docId);
      socket.leave(`doc:${docId}`);

      await collaborationStore.leaveRoom(docId, socket.id);
      const activeUsers = collaborationStore.getActiveUsers(docId);
      io.to(`doc:${docId}`).emit('presence:update', { users: activeUsers });
    };

    socket.on('doc:join', async ({ documentId }) => {
      try {
        if (!documentId) return;
        const doc = await Document.findById(documentId).lean();
        if (!doc) {
          socket.emit('doc:error', { message: 'Document not found.' });
          return;
        }

        const role = getDocumentRole(doc, socket.user.id);
        if (!canView(role)) {
          socket.emit('doc:error', { message: 'You do not have access to this document.' });
          return;
        }

        // Leave previous rooms if switching docs on same socket
        for (const prevDocId of Array.from(joinedDocs)) {
          if (prevDocId !== documentId) {
            await leaveDocRoom(prevDocId);
          }
        }

        const room = await collaborationStore.joinRoom(documentId, socket.id, {
          userId: socket.user.id,
          name: socket.user.name,
          email: socket.user.email,
          avatarColor: socket.user.avatarColor,
          role,
        });

        if (!room) {
          socket.emit('doc:error', { message: 'Unable to load document room.' });
          return;
        }

        joinedDocs.add(documentId);
        socket.join(`doc:${documentId}`);

        const activeUsers = collaborationStore.getActiveUsers(documentId);
        socket.emit('doc:joined', {
          documentId,
          title: room.title,
          content: room.content,
          versionNumber: room.versionNumber,
          role,
          users: activeUsers,
        });

        socket.to(`doc:${documentId}`).emit('presence:update', { users: activeUsers });
      } catch (err) {
        console.error('[Socket doc:join]', err);
        socket.emit('doc:error', { message: 'Failed to join document room.' });
      }
    });

    socket.on('doc:leave', async ({ documentId }) => {
      await leaveDocRoom(documentId);
    });

    socket.on('doc:edit', async ({ documentId, content, cursor }) => {
      try {
        if (!documentId || typeof content !== 'string') return;

        const doc = await Document.findById(documentId).select('owner collaborators').lean();
        const role = getDocumentRole(doc, socket.user.id);
        if (!canEdit(role)) {
          socket.emit('doc:error', { message: 'Read-only viewers cannot edit this document.' });
          return;
        }

        collaborationStore.applyEdit(documentId, {
          content,
          userId: socket.user.id,
        });

        if (cursor) {
          collaborationStore.updateCursor(documentId, socket.id, cursor);
        }

        socket.to(`doc:${documentId}`).emit('doc:update', {
          content,
          editedBy: {
            id: socket.user.id,
            name: socket.user.name,
            avatarColor: socket.user.avatarColor,
          },
          socketId: socket.id,
          cursor: cursor || null,
          updatedAt: Date.now(),
        });
      } catch (err) {
        console.error('[Socket doc:edit]', err);
      }
    });

    socket.on('doc:title', async ({ documentId, title }) => {
      try {
        if (!documentId || typeof title !== 'string') return;

        const doc = await Document.findById(documentId).select('owner collaborators').lean();
        const role = getDocumentRole(doc, socket.user.id);
        if (!canEdit(role)) {
          socket.emit('doc:error', { message: 'Read-only viewers cannot rename this document.' });
          return;
        }

        const updatedTitle = await collaborationStore.applyTitleUpdate(documentId, {
          title,
          userId: socket.user.id,
        });

        socket.to(`doc:${documentId}`).emit('doc:title-updated', {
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

    socket.on('cursor:move', ({ documentId, cursor }) => {
      if (!documentId || !joinedDocs.has(documentId) || !cursor) return;
      const updatedUser = collaborationStore.updateCursor(documentId, socket.id, cursor);
      if (!updatedUser) return;

      socket.to(`doc:${documentId}`).emit('cursor:updated', {
        socketId: socket.id,
        userId: socket.user.id,
        name: socket.user.name,
        avatarColor: socket.user.avatarColor,
        cursor: updatedUser.cursor,
      });
    });

    socket.on('typing:start', ({ documentId }) => {
      if (!documentId || !joinedDocs.has(documentId)) return;
      const updated = collaborationStore.updateTyping(documentId, socket.id, true);
      if (!updated) return;

      socket.to(`doc:${documentId}`).emit('typing:updated', {
        socketId: socket.id,
        userId: socket.user.id,
        name: socket.user.name,
        isTyping: true,
      });
    });

    socket.on('typing:stop', ({ documentId }) => {
      if (!documentId || !joinedDocs.has(documentId)) return;
      const updated = collaborationStore.updateTyping(documentId, socket.id, false);
      if (!updated) return;

      socket.to(`doc:${documentId}`).emit('typing:updated', {
        socketId: socket.id,
        userId: socket.user.id,
        name: socket.user.name,
        isTyping: false,
      });
    });

    socket.on('disconnect', async () => {
      for (const docId of Array.from(joinedDocs)) {
        await leaveDocRoom(docId);
      }
    });
  });
}

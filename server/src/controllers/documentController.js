import crypto from 'crypto';
import Document from '../models/Document.js';
import DocumentVersion from '../models/DocumentVersion.js';
import User from '../models/User.js';
import { AppError } from '../middleware/errorHandler.js';
import { canEdit, canView, getDocumentRole, isOwner } from '../utils/permissions.js';
import collaborationStore from '../services/collaborationStore.js';

function formatDocumentResponse(doc, userId) {
  const role = getDocumentRole(doc, userId);
  const obj = doc.toObject ? doc.toObject() : { ...doc };

  const response = {
    id: obj._id.toString(),
    title: obj.title,
    content: obj.content,
    owner: obj.owner
      ? {
          id: obj.owner._id ? obj.owner._id.toString() : obj.owner.toString(),
          name: obj.owner.name,
          email: obj.owner.email,
          avatarColor: obj.owner.avatarColor,
        }
      : null,
    collaborators: (obj.collaborators || []).map((c) => ({
      user: c.user
        ? {
            id: c.user._id ? c.user._id.toString() : c.user.toString(),
            name: c.user.name,
            email: c.user.email,
            avatarColor: c.user.avatarColor,
          }
        : null,
      role: c.role,
      addedAt: c.addedAt,
    })),
    lastEditedBy: obj.lastEditedBy
      ? {
          id: obj.lastEditedBy._id ? obj.lastEditedBy._id.toString() : obj.lastEditedBy.toString(),
          name: obj.lastEditedBy.name,
          email: obj.lastEditedBy.email,
        }
      : null,
    currentVersionNumber: obj.currentVersionNumber,
    role,
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
  };

  if (isOwner(role)) {
    response.inviteLink = {
      enabled: Boolean(obj.inviteLink?.enabled),
      role: obj.inviteLink?.role || 'viewer',
      token: obj.inviteLink?.token || null,
    };
  }

  return response;
}

export async function listDocuments(req, res, next) {
  try {
    const userId = req.user._id;
    const { search = '', filter = 'all' } = req.query;

    let accessQuery;
    if (filter === 'owned') {
      accessQuery = { owner: userId };
    } else if (filter === 'shared') {
      accessQuery = { 'collaborators.user': userId };
    } else {
      accessQuery = {
        $or: [{ owner: userId }, { 'collaborators.user': userId }],
      };
    }

    const query = { ...accessQuery };
    if (search.trim()) {
      const regex = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      query.$and = [{ $or: [{ title: regex }, { content: regex }] }];
    }

    const docs = await Document.find(query)
      .populate('owner', 'name email avatarColor')
      .populate('collaborators.user', 'name email avatarColor')
      .populate('lastEditedBy', 'name email')
      .sort({ updatedAt: -1 })
      .lean();

    const formatted = docs.map((doc) => {
      const role = getDocumentRole(doc, userId);
      const plainText = (doc.content || '').replace(/[#*_`>\-\[\]()!]/g, ' ').replace(/\s+/g, ' ').trim();
      return {
        id: doc._id.toString(),
        title: doc.title,
        snippet: plainText.slice(0, 140),
        owner: doc.owner
          ? {
              id: doc.owner._id.toString(),
              name: doc.owner.name,
              email: doc.owner.email,
              avatarColor: doc.owner.avatarColor,
            }
          : null,
        collaboratorsCount: (doc.collaborators || []).length,
        collaborators: (doc.collaborators || []).slice(0, 4).map((c) => ({
          user: c.user
            ? {
                id: c.user._id.toString(),
                name: c.user.name,
                avatarColor: c.user.avatarColor,
              }
            : null,
          role: c.role,
        })),
        lastEditedBy: doc.lastEditedBy
          ? {
              id: doc.lastEditedBy._id.toString(),
              name: doc.lastEditedBy.name,
            }
          : null,
        currentVersionNumber: doc.currentVersionNumber,
        role,
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
      };
    });

    res.json({ documents: formatted });
  } catch (err) {
    next(err);
  }
}

export async function createDocument(req, res, next) {
  try {
    const userId = req.user._id;
    const title = (req.body.title || '').trim() || 'Untitled Document';
    const content = typeof req.body.content === 'string' ? req.body.content : '';

    const doc = await Document.create({
      title,
      content,
      owner: userId,
      lastEditedBy: userId,
      currentVersionNumber: 1,
    });

    await DocumentVersion.create({
      document: doc._id,
      versionNumber: 1,
      label: 'Initial version',
      type: 'checkpoint',
      title: doc.title,
      content: doc.content,
      createdBy: userId,
    });

    const populated = await Document.findById(doc._id)
      .populate('owner', 'name email avatarColor')
      .populate('collaborators.user', 'name email avatarColor')
      .populate('lastEditedBy', 'name email');

    res.status(201).json({
      document: formatDocumentResponse(populated, userId),
    });
  } catch (err) {
    next(err);
  }
}

export async function getDocument(req, res, next) {
  try {
    const doc = await Document.findById(req.params.id)
      .populate('owner', 'name email avatarColor')
      .populate('collaborators.user', 'name email avatarColor')
      .populate('lastEditedBy', 'name email');

    if (!doc) {
      throw new AppError('Document not found.', 404);
    }

    const role = getDocumentRole(doc, req.user._id);
    if (!canView(role)) {
      throw new AppError('You do not have permission to view this document.', 403);
    }

    const response = formatDocumentResponse(doc, req.user._id);
    const live = collaborationStore.getLatestContent(req.params.id);
    if (live) {
      response.content = live.content;
      response.title = live.title;
      response.currentVersionNumber = live.versionNumber;
    }

    res.json({ document: response });
  } catch (err) {
    next(err);
  }
}

export async function updateDocument(req, res, next) {
  try {
    const doc = await Document.findById(req.params.id);
    if (!doc) {
      throw new AppError('Document not found.', 404);
    }

    const role = getDocumentRole(doc, req.user._id);
    if (!canEdit(role)) {
      throw new AppError('You only have read-only access to this document.', 403);
    }

    const titleChanged = typeof req.body.title === 'string' && req.body.title.trim() !== doc.title;
    if (typeof req.body.title === 'string') {
      doc.title = req.body.title.trim() || 'Untitled Document';
    }
    if (typeof req.body.content === 'string') {
      doc.content = req.body.content;
    }
    doc.lastEditedBy = req.user._id;
    await doc.save();

    collaborationStore.syncExternalUpdate(doc._id.toString(), {
      title: doc.title,
      content: doc.content,
      versionNumber: doc.currentVersionNumber,
    });

    if (titleChanged) {
      const io = req.app.get('io');
      io?.to(`doc:${doc._id.toString()}`).emit('doc:title-updated', {
        title: doc.title,
        updatedBy: { id: req.user._id.toString(), name: req.user.name },
      });
    }

    const populated = await Document.findById(doc._id)
      .populate('owner', 'name email avatarColor')
      .populate('collaborators.user', 'name email avatarColor')
      .populate('lastEditedBy', 'name email');

    res.json({ document: formatDocumentResponse(populated, req.user._id) });
  } catch (err) {
    next(err);
  }
}

export async function deleteDocument(req, res, next) {
  try {
    const doc = await Document.findById(req.params.id);
    if (!doc) {
      throw new AppError('Document not found.', 404);
    }

    const role = getDocumentRole(doc, req.user._id);
    if (!isOwner(role)) {
      throw new AppError('Only the document owner can delete this document.', 403);
    }

    const docId = doc._id.toString();
    await DocumentVersion.deleteMany({ document: doc._id });
    await doc.deleteOne();

    const io = req.app.get('io');
    io?.to(`doc:${docId}`).emit('doc:deleted', { documentId: docId });

    res.json({ message: 'Document deleted successfully.' });
  } catch (err) {
    next(err);
  }
}

export async function shareDocument(req, res, next) {
  try {
    const doc = await Document.findById(req.params.id);
    if (!doc) {
      throw new AppError('Document not found.', 404);
    }

    const role = getDocumentRole(doc, req.user._id);
    if (!isOwner(role)) {
      throw new AppError('Only the document owner can manage collaborators.', 403);
    }

    const targetEmail = req.body.email.toLowerCase().trim();
    const targetUser = await User.findOne({ email: targetEmail });
    if (!targetUser) {
      throw new AppError(`No user found with email ${targetEmail}.`, 404);
    }

    if (targetUser._id.toString() === doc.owner.toString()) {
      throw new AppError('You are already the owner of this document.', 400);
    }

    const existingCollab = doc.collaborators.find(
      (c) => c.user.toString() === targetUser._id.toString()
    );

    if (existingCollab) {
      existingCollab.role = req.body.role;
    } else {
      doc.collaborators.push({
        user: targetUser._id,
        role: req.body.role,
      });
    }

    await doc.save();

    const populated = await Document.findById(doc._id)
      .populate('owner', 'name email avatarColor')
      .populate('collaborators.user', 'name email avatarColor')
      .populate('lastEditedBy', 'name email');

    res.json({ document: formatDocumentResponse(populated, req.user._id) });
  } catch (err) {
    next(err);
  }
}

export async function updateCollaboratorRole(req, res, next) {
  try {
    const doc = await Document.findById(req.params.id);
    if (!doc) {
      throw new AppError('Document not found.', 404);
    }

    const callerRole = getDocumentRole(doc, req.user._id);
    if (!isOwner(callerRole)) {
      throw new AppError('Only the document owner can update collaborator permissions.', 403);
    }

    const collab = doc.collaborators.find((c) => c.user.toString() === req.params.userId);
    if (!collab) {
      throw new AppError('Collaborator not found on this document.', 404);
    }

    collab.role = req.body.role;
    await doc.save();

    const io = req.app.get('io');
    io?.to(`doc:${doc._id.toString()}`).emit('doc:permission-updated', {
      userId: req.params.userId,
      role: req.body.role,
    });

    const populated = await Document.findById(doc._id)
      .populate('owner', 'name email avatarColor')
      .populate('collaborators.user', 'name email avatarColor')
      .populate('lastEditedBy', 'name email');

    res.json({ document: formatDocumentResponse(populated, req.user._id) });
  } catch (err) {
    next(err);
  }
}

export async function removeCollaborator(req, res, next) {
  try {
    const doc = await Document.findById(req.params.id);
    if (!doc) {
      throw new AppError('Document not found.', 404);
    }

    const callerRole = getDocumentRole(doc, req.user._id);
    const isSelfLeave = req.user._id.toString() === req.params.userId;

    if (!isOwner(callerRole) && !isSelfLeave) {
      throw new AppError('Only the document owner can remove collaborators.', 403);
    }

    if (doc.owner.toString() === req.params.userId) {
      throw new AppError('Cannot remove the document owner.', 400);
    }

    const beforeCount = doc.collaborators.length;
    doc.collaborators = doc.collaborators.filter(
      (c) => c.user.toString() !== req.params.userId
    );

    if (doc.collaborators.length === beforeCount) {
      throw new AppError('Collaborator not found on this document.', 404);
    }

    await doc.save();

    const io = req.app.get('io');
    io?.to(`doc:${doc._id.toString()}`).emit('doc:access-revoked', {
      userId: req.params.userId,
    });

    const populated = await Document.findById(doc._id)
      .populate('owner', 'name email avatarColor')
      .populate('collaborators.user', 'name email avatarColor')
      .populate('lastEditedBy', 'name email');

    res.json({ document: formatDocumentResponse(populated, req.user._id) });
  } catch (err) {
    next(err);
  }
}

export async function configureInviteLink(req, res, next) {
  try {
    const doc = await Document.findById(req.params.id);
    if (!doc) {
      throw new AppError('Document not found.', 404);
    }

    const callerRole = getDocumentRole(doc, req.user._id);
    if (!isOwner(callerRole)) {
      throw new AppError('Only the document owner can manage invite links.', 403);
    }

    const { enabled, role, regenerate } = req.body;
    if (!doc.inviteLink) {
      doc.inviteLink = { enabled: false, role: 'viewer' };
    }

    if (typeof enabled === 'boolean') {
      doc.inviteLink.enabled = enabled;
    }
    if (role) {
      doc.inviteLink.role = role;
    }
    if (regenerate || (doc.inviteLink.enabled && !doc.inviteLink.token)) {
      doc.inviteLink.token = crypto.randomBytes(18).toString('base64url');
    }

    await doc.save();

    res.json({
      inviteLink: {
        enabled: doc.inviteLink.enabled,
        role: doc.inviteLink.role,
        token: doc.inviteLink.token || null,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function joinByInviteLink(req, res, next) {
  try {
    const { token } = req.params;
    if (!token) {
      throw new AppError('Invite token is required.', 400);
    }

    const doc = await Document.findOne({ 'inviteLink.token': token });
    if (!doc || !doc.inviteLink?.enabled) {
      throw new AppError('This invite link is invalid or has been disabled.', 404);
    }

    const userId = req.user._id.toString();
    if (doc.owner.toString() === userId) {
      return res.json({
        documentId: doc._id.toString(),
        role: 'owner',
        title: doc.title,
      });
    }

    const existing = doc.collaborators.find((c) => c.user.toString() === userId);
    const inviteRole = doc.inviteLink.role || 'viewer';

    if (!existing) {
      doc.collaborators.push({ user: req.user._id, role: inviteRole });
      await doc.save();
    } else if (existing.role === 'viewer' && inviteRole === 'editor') {
      existing.role = 'editor';
      await doc.save();
    }

    const finalRole = getDocumentRole(doc, req.user._id);
    res.json({
      documentId: doc._id.toString(),
      role: finalRole,
      title: doc.title,
    });
  } catch (err) {
    next(err);
  }
}

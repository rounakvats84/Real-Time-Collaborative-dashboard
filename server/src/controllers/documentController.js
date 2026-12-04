import crypto from 'crypto';
import Document from '../models/Document.js';
import DocumentUpdate from '../models/DocumentUpdate.js';
import DocumentVersion from '../models/DocumentVersion.js';
import User from '../models/User.js';
import { AppError } from '../middleware/errorHandler.js';
import { canEdit, canView, getDocumentRole, isAdmin } from '../utils/permissions.js';
import defaultStore from '../services/collaborationStore.js';
import defaultBus from '../services/redisBus.js';
import { createInitialCrdtState } from '../utils/yjsHelpers.js';
import {
  notifyDocDeleted,
  notifyExternalUpdate,
  notifyRoleUpdated,
  notifyUserKicked,
} from '../utils/realtimeNotify.js';

function getServices(req) {
  return {
    io: req.app.get('io'),
    store: req.app.get('collaborationStore') || defaultStore,
    bus: req.app.get('redisBus') || defaultBus,
  };
}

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
    docEpoch: obj.docEpoch ?? 1,
    role,
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
  };

  if (isAdmin(role)) {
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
      const plainText = (doc.content || '')
        .replace(/[#*_`>\-\[\]()!]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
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
        docEpoch: doc.docEpoch ?? 1,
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
    const initialSnapshot = createInitialCrdtState(content);

    const doc = await Document.create({
      title,
      content,
      crdtState: initialSnapshot,
      latestSnapshot: initialSnapshot,
      docEpoch: 1,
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
      snapshot: initialSnapshot,
      docEpoch: 1,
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

    const { store } = getServices(req);
    const response = formatDocumentResponse(doc, req.user._id);
    const live = store.getLatestContent(req.params.id);
    if (live) {
      response.content = live.content;
      response.title = live.title;
      response.currentVersionNumber = live.versionNumber;
      response.docEpoch = live.docEpoch;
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

    const docId = doc._id.toString();
    const titleChanged = typeof req.body.title === 'string' && req.body.title.trim() !== doc.title;
    const contentChanged = typeof req.body.content === 'string' && req.body.content !== doc.content;

    if (titleChanged && !isAdmin(role)) {
      throw new AppError('Only a document admin can rename this document.', 403);
    }

    if (typeof req.body.title === 'string') {
      doc.title = req.body.title.trim() || 'Untitled Document';
    }
    if (typeof req.body.content === 'string') {
      doc.content = req.body.content;
    }
    doc.lastEditedBy = req.user._id;

    const { io, store, bus } = getServices(req);
    const { crdtState, yjsUpdate, docEpoch } = await store.applyExternalContentUpdate(docId, {
      title: doc.title,
      content: contentChanged ? doc.content : undefined,
      versionNumber: doc.currentVersionNumber,
      userId: req.user._id.toString(),
    });
    if (crdtState) {
      doc.crdtState = crdtState;
      doc.latestSnapshot = crdtState;
      doc.pendingUpdateCount = 0;
    }

    await doc.save();

    await notifyExternalUpdate({
      io,
      bus,
      docId,
      titleChanged,
      title: doc.title,
      yjsUpdate,
      user: { id: req.user._id.toString(), name: req.user.name },
      docEpoch,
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

export async function deleteDocument(req, res, next) {
  try {
    const doc = await Document.findById(req.params.id);
    if (!doc) {
      throw new AppError('Document not found.', 404);
    }

    const role = getDocumentRole(doc, req.user._id);
    if (!isAdmin(role)) {
      throw new AppError('Only a document admin can delete this document.', 403);
    }

    const docId = doc._id.toString();
    await Promise.all([
      DocumentVersion.deleteMany({ document: doc._id }),
      DocumentUpdate.deleteMany({ documentId: doc._id }),
    ]);
    await doc.deleteOne();

    const { bus } = getServices(req);
    await notifyDocDeleted({ bus, docId });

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
    if (!isAdmin(role)) {
      throw new AppError('Only a document admin can manage collaborators.', 403);
    }

    const targetEmail = req.body.email.toLowerCase().trim();
    const targetUser = await User.findOne({ email: targetEmail });
    if (!targetUser) {
      throw new AppError(`No user found with email ${targetEmail}.`, 404);
    }

    if (targetUser._id.toString() === doc.owner.toString()) {
      throw new AppError('The document creator is already a document admin.', 400);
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

    if (existingCollab) {
      const { bus } = getServices(req);
      await notifyRoleUpdated({
        bus,
        docId: doc._id.toString(),
        userId: targetUser._id.toString(),
        role: req.body.role,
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

export async function updateCollaboratorRole(req, res, next) {
  try {
    const doc = await Document.findById(req.params.id);
    if (!doc) {
      throw new AppError('Document not found.', 404);
    }

    const callerRole = getDocumentRole(doc, req.user._id);
    if (!isAdmin(callerRole)) {
      throw new AppError('Only a document admin can update collaborator permissions.', 403);
    }

    if (doc.owner.toString() === req.params.userId) {
      throw new AppError('Cannot change the primary document creator role.', 400);
    }

    const collab = doc.collaborators.find((c) => c.user.toString() === req.params.userId);
    if (!collab) {
      throw new AppError('Collaborator not found on this document.', 404);
    }

    collab.role = req.body.role;
    await doc.save();

    const docId = doc._id.toString();
    const { bus } = getServices(req);
    await notifyRoleUpdated({
      bus,
      docId,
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

    if (!isAdmin(callerRole) && !isSelfLeave) {
      throw new AppError('Only a document admin can remove collaborators.', 403);
    }

    if (doc.owner.toString() === req.params.userId) {
      throw new AppError('Cannot remove the document creator.', 400);
    }

    const beforeCount = doc.collaborators.length;
    doc.collaborators = doc.collaborators.filter(
      (c) => c.user.toString() !== req.params.userId
    );

    if (doc.collaborators.length === beforeCount) {
      throw new AppError('Collaborator not found on this document.', 404);
    }

    await doc.save();

    const docId = doc._id.toString();
    const { bus } = getServices(req);
    await notifyUserKicked({
      bus,
      docId,
      userId: req.params.userId,
      reason: isSelfLeave
        ? 'You left this document.'
        : 'Your access to this document was revoked by the document admin.',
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
    if (!isAdmin(callerRole)) {
      throw new AppError('Only a document admin can manage invite links.', 403);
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
        role: 'admin',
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

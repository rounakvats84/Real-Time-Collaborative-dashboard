import * as Y from 'yjs';
import Document from '../models/Document.js';
import DocumentVersion from '../models/DocumentVersion.js';
import { AppError } from '../middleware/errorHandler.js';
import { canEdit, canView, getDocumentRole, isAdmin } from '../utils/permissions.js';
import defaultStore from '../services/collaborationStore.js';
import defaultBus from '../services/redisBus.js';
import defaultMetrics from '../services/metricsService.js';
import { toUint8Array } from '../utils/yjsHelpers.js';
import { notifyRollback } from '../utils/realtimeNotify.js';

function getServices(req) {
  return {
    io: req.app.get('io'),
    store: req.app.get('collaborationStore') || defaultStore,
    bus: req.app.get('redisBus') || defaultBus,
    metrics: req.app.get('metricsService') || defaultMetrics,
  };
}

function decodeTextFromSnapshot(snapshot) {
  const bytes = toUint8Array(snapshot);
  if (!bytes) return '';
  const tempDoc = new Y.Doc();
  try {
    Y.applyUpdate(tempDoc, bytes);
    return tempDoc.getText('content').toString();
  } finally {
    tempDoc.destroy();
  }
}

export async function listVersions(req, res, next) {
  try {
    const doc = await Document.findById(req.params.id).lean();
    if (!doc) {
      throw new AppError('Document not found.', 404);
    }

    const role = getDocumentRole(doc, req.user._id);
    if (!canView(role)) {
      throw new AppError('You do not have permission to view version history.', 403);
    }

    const versions = await DocumentVersion.find({ document: doc._id })
      .populate('createdBy', 'name email avatarColor')
      .sort({ versionNumber: -1 })
      .lean();

    const formatted = versions.map((v) => ({
      id: v._id.toString(),
      versionNumber: v.versionNumber,
      label:
        v.label ||
        (v.type === 'compaction'
          ? 'Auto-Compaction'
          : v.type === 'auto'
            ? 'Auto-saved snapshot'
            : `Version ${v.versionNumber}`),
      type: v.type,
      title: v.title,
      contentLength: (v.content || '').length,
      lineCount: (v.content || '').split('\n').length,
      createdBy: v.createdBy
        ? {
            id: v.createdBy._id.toString(),
            name: v.createdBy.name,
            email: v.createdBy.email,
            avatarColor: v.createdBy.avatarColor,
          }
        : null,
      createdAt: v.createdAt,
    }));

    res.json({ versions: formatted });
  } catch (err) {
    next(err);
  }
}

export async function getVersion(req, res, next) {
  try {
    const doc = await Document.findById(req.params.id).lean();
    if (!doc) {
      throw new AppError('Document not found.', 404);
    }

    const role = getDocumentRole(doc, req.user._id);
    if (!canView(role)) {
      throw new AppError('You do not have permission to view this version.', 403);
    }

    const version = await DocumentVersion.findOne({
      _id: req.params.versionId,
      document: doc._id,
    })
      .select('+snapshot')
      .populate('createdBy', 'name email avatarColor')
      .lean();

    if (!version) {
      throw new AppError('Version snapshot not found.', 404);
    }

    const resolvedContent =
      typeof version.content === 'string' && version.content.length > 0
        ? version.content
        : version.snapshot
          ? decodeTextFromSnapshot(version.snapshot)
          : version.content ?? '';

    res.json({
      version: {
        id: version._id.toString(),
        versionNumber: version.versionNumber,
        label:
          version.label ||
          (version.type === 'compaction'
            ? 'Auto-Compaction'
            : version.type === 'auto'
              ? 'Auto-saved snapshot'
              : `Version ${version.versionNumber}`),
        type: version.type,
        title: version.title,
        content: resolvedContent,
        createdBy: version.createdBy
          ? {
              id: version.createdBy._id.toString(),
              name: version.createdBy.name,
              email: version.createdBy.email,
              avatarColor: version.createdBy.avatarColor,
            }
          : null,
        createdAt: version.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function createCheckpoint(req, res, next) {
  try {
    const doc = await Document.findById(req.params.id);
    if (!doc) {
      throw new AppError('Document not found.', 404);
    }

    const role = getDocumentRole(doc, req.user._id);
    if (!canEdit(role)) {
      throw new AppError('Only editors and admins can create version checkpoints.', 403);
    }

    const { store } = getServices(req);
    const live = store.getLatestContent(doc._id.toString());
    const currentTitle = live ? live.title : doc.title;
    const currentContent = live ? live.content : doc.content;

    const nextVersionNumber = Math.max(doc.currentVersionNumber, live?.versionNumber || 1) + 1;

    doc.title = currentTitle;
    doc.content = currentContent;
    doc.currentVersionNumber = nextVersionNumber;
    doc.lastEditedBy = req.user._id;

    const { crdtState, docEpoch } = await store.applyExternalContentUpdate(doc._id.toString(), {
      title: doc.title,
      versionNumber: nextVersionNumber,
      userId: req.user._id.toString(),
      compact: true,
    });
    if (crdtState) {
      doc.crdtState = crdtState;
      doc.latestSnapshot = crdtState;
      doc.pendingUpdateCount = 0;
    }

    await doc.save();

    const label = (req.body.label || '').trim() || `Checkpoint v${nextVersionNumber}`;
    const version = await DocumentVersion.create({
      document: doc._id,
      versionNumber: nextVersionNumber,
      label,
      type: 'checkpoint',
      title: currentTitle,
      content: currentContent,
      snapshot: crdtState || null,
      docEpoch: docEpoch || doc.docEpoch || 1,
      createdBy: req.user._id,
    });

    const populated = await DocumentVersion.findById(version._id)
      .populate('createdBy', 'name email avatarColor')
      .lean();

    res.status(201).json({
      version: {
        id: populated._id.toString(),
        versionNumber: populated.versionNumber,
        label: populated.label,
        type: populated.type,
        title: populated.title,
        content: populated.content,
        contentLength: (populated.content || '').length,
        lineCount: (populated.content || '').split('\n').length,
        createdBy: populated.createdBy
          ? {
              id: populated.createdBy._id.toString(),
              name: populated.createdBy.name,
              email: populated.createdBy.email,
              avatarColor: populated.createdBy.avatarColor,
            }
          : null,
        createdAt: populated.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * CRDT-Safe Version Rollback (Document Admin Only).
 *
 * Strategy: Transaction-Based Diff/Replace.
 * Applies the target snapshot's Markdown content as a single atomic origin-tagged ('rollback')
 * Yjs transaction inside the active Y.Doc, compacts the state, persists a rollback
 * DocumentVersion snapshot, propagates to peer instances via Redis Bus, and broadcasts
 * the resulting binary Yjs update so all connected peers converge cleanly.
 */
export async function rollbackVersion(req, res, next) {
  try {
    const doc = await Document.findById(req.params.id);
    if (!doc) {
      throw new AppError('Document not found.', 404);
    }

    const role = getDocumentRole(doc, req.user._id);
    if (!isAdmin(role)) {
      throw new AppError('Only document admins can trigger version rollback.', 403);
    }

    const targetVersion = await DocumentVersion.findOne({
      _id: req.params.versionId,
      document: doc._id,
    })
      .select('+snapshot')
      .lean();

    if (!targetVersion) {
      throw new AppError('Target version snapshot not found.', 404);
    }

    const restoredContent = targetVersion.snapshot
      ? decodeTextFromSnapshot(targetVersion.snapshot)
      : targetVersion.content ?? '';

    const { io, store, bus, metrics } = getServices(req);
    const docId = doc._id.toString();
    const live = store.getLatestContent(docId);
    const nextVersionNumber = Math.max(doc.currentVersionNumber, live?.versionNumber || 1) + 1;

    doc.title = targetVersion.title || doc.title;
    doc.content = restoredContent;
    doc.currentVersionNumber = nextVersionNumber;
    doc.lastEditedBy = req.user._id;

    const { crdtState, yjsUpdate, docEpoch } = await store.applyExternalContentUpdate(docId, {
      title: doc.title,
      content: restoredContent,
      versionNumber: nextVersionNumber,
      userId: req.user._id.toString(),
      origin: 'rollback',
      compact: true,
    });
    if (crdtState) {
      doc.crdtState = crdtState;
      doc.latestSnapshot = crdtState;
      doc.pendingUpdateCount = 0;
    }

    await doc.save();

    const restoredVersion = await DocumentVersion.create({
      document: doc._id,
      versionNumber: nextVersionNumber,
      label: `Rollback to v${targetVersion.versionNumber}`,
      type: 'rollback',
      title: doc.title,
      content: doc.content,
      snapshot: crdtState || null,
      docEpoch: docEpoch || doc.docEpoch || 1,
      createdBy: req.user._id,
    });

    metrics.recordRollback();

    await notifyRollback({
      io,
      bus,
      docId,
      title: doc.title,
      content: doc.content,
      yjsUpdate,
      versionNumber: nextVersionNumber,
      docEpoch: docEpoch || doc.docEpoch || 1,
      restoredFromVersion: targetVersion.versionNumber,
      restoredBy: {
        id: req.user._id.toString(),
        name: req.user.name,
      },
    });

    res.json({
      document: {
        id: docId,
        title: doc.title,
        content: doc.content,
        currentVersionNumber: nextVersionNumber,
      },
      version: {
        id: restoredVersion._id.toString(),
        versionNumber: restoredVersion.versionNumber,
        label: restoredVersion.label,
        type: restoredVersion.type,
        createdAt: restoredVersion.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Coordinates real-time Socket.io broadcasts and cross-instance Redis control events
 * triggered from Express REST controllers.
 */

export async function notifyRoleUpdated({ bus, docId, userId, role }) {
  if (!bus) return;
  await bus.publishControl({
    type: 'role-updated',
    docId,
    userId,
    role,
  });
}

export async function notifyUserKicked({ bus, docId, userId, reason }) {
  if (!bus) return;
  await bus.publishControl({
    type: 'kick',
    docId,
    userId,
    reason: reason || 'Your access to this document was revoked by the document admin.',
  });
}

export async function notifyDocDeleted({ bus, docId }) {
  if (!bus) return;
  await bus.publishControl({
    type: 'doc-deleted',
    docId,
  });
}

export async function notifyRollback({
  io,
  bus,
  docId,
  title,
  content,
  yjsUpdate,
  versionNumber,
  docEpoch,
  restoredFromVersion,
  restoredBy,
}) {
  const yjsBuffer = yjsUpdate ? Buffer.from(yjsUpdate) : null;

  io?.to(`doc:${docId}`).emit('doc:rolled-back', {
    documentId: docId,
    title,
    content,
    yjsUpdate: yjsBuffer,
    versionNumber,
    docEpoch,
    restoredFromVersion,
    restoredBy,
  });

  if (bus) {
    await bus.publishControl(
      {
        type: 'rollback',
        docId,
        title,
        versionNumber,
        docEpoch,
        yjsUpdateBase64: yjsBuffer ? yjsBuffer.toString('base64') : null,
      },
      { executeLocally: false }
    );
  }
}

export async function notifyExternalUpdate({
  io,
  bus,
  docId,
  titleChanged,
  title,
  yjsUpdate,
  user,
  docEpoch = 1,
}) {
  if (titleChanged) {
    io?.to(`doc:${docId}`).emit('doc:title-updated', {
      documentId: docId,
      title,
      updatedBy: { id: user.id, name: user.name },
    });
    if (bus) {
      await bus.publishControl(
        {
          type: 'title-updated',
          docId,
          title,
        },
        { executeLocally: false }
      );
    }
  }

  if (yjsUpdate) {
    const updateBuf = Buffer.from(yjsUpdate);
    io?.to(`doc:${docId}`).emit('doc:update', {
      documentId: docId,
      update: updateBuf,
      editedBy: { id: user.id, name: user.name },
      socketId: null,
      updatedAt: Date.now(),
    });
    bus?.publishCrdtUpdate(docId, updateBuf, user.id, docEpoch);
  }
}

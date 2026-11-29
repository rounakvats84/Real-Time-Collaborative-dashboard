/**
 * Resolves a user's role on a document.
 * Supports both populated and unpopulated owner/collaborator user references.
 * @returns {'owner' | 'editor' | 'viewer' | null}
 */
export function getDocumentRole(doc, userId) {
  if (!doc || !userId) return null;
  const uid = userId.toString();
  const ownerId = doc.owner?._id ? doc.owner._id.toString() : doc.owner?.toString();

  if (ownerId === uid) {
    return 'owner';
  }

  const collab = doc.collaborators?.find((entry) => {
    const collabId = entry.user?._id ? entry.user._id.toString() : entry.user?.toString();
    return collabId === uid;
  });

  return collab ? collab.role : null;
}

export function canView(role) {
  return role === 'owner' || role === 'editor' || role === 'viewer';
}

export function canEdit(role) {
  return role === 'owner' || role === 'editor';
}

export function isOwner(role) {
  return role === 'owner';
}

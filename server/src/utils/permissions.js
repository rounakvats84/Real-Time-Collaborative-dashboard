/**
 * Resolves a user's document-scoped role on a specific document.
 * Supports both populated and unpopulated owner/collaborator user references.
 * Document creators (owner) and co-admins resolve to 'admin'.
 * @returns {'admin' | 'editor' | 'viewer' | null}
 */
export function getDocumentRole(doc, userId) {
  if (!doc || !userId) return null;
  const uid = userId.toString();
  const ownerId = doc.owner?._id ? doc.owner._id.toString() : doc.owner?.toString();

  if (ownerId === uid) {
    return 'admin';
  }

  const collab = doc.collaborators?.find((entry) => {
    const collabId = entry.user?._id ? entry.user._id.toString() : entry.user?.toString();
    return collabId === uid;
  });

  if (!collab) return null;
  return collab.role === 'owner' ? 'admin' : collab.role;
}

export function isAdmin(role) {
  return role === 'admin' || role === 'owner';
}

export function isOwner(role) {
  return isAdmin(role);
}

export function canEdit(role) {
  return isAdmin(role) || role === 'editor';
}

export function canView(role) {
  return canEdit(role) || role === 'viewer';
}

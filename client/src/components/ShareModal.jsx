import { useState } from 'react';
import { Check, Copy, Link2, RefreshCw, Shield, Trash2, UserPlus, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { documentsApi, getErrorMessage } from '../services/api';

export default function ShareModal({ documentData, currentUserId, onClose, onDocumentUpdated }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('editor');
  const [submitting, setSubmitting] = useState(false);
  const [linkLoading, setLinkLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  const isAdmin = documentData?.role === 'admin' || documentData?.role === 'owner';
  const inviteLink = documentData?.inviteLink || { enabled: false, role: 'viewer', token: null };
  const fullInviteUrl = inviteLink.token
    ? `${window.location.origin}/invite/${inviteLink.token}`
    : '';

  const handleInviteByEmail = async (e) => {
    e.preventDefault();
    if (!email.trim()) return;
    setSubmitting(true);
    try {
      const data = await documentsApi.share(documentData.id, {
        email: email.trim(),
        role,
      });
      onDocumentUpdated(data.document);
      setEmail('');
      toast.success('Collaborator added!');
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRoleChange = async (userId, newRole) => {
    try {
      const data = await documentsApi.updateRole(documentData.id, userId, newRole);
      onDocumentUpdated(data.document);
      toast.success('Permission updated');
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  const handleRemoveCollaborator = async (userId) => {
    try {
      const data = await documentsApi.removeCollaborator(documentData.id, userId);
      onDocumentUpdated(data.document);
      toast.success('Collaborator removed');
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  const handleUpdateInviteLink = async (payload) => {
    setLinkLoading(true);
    try {
      const data = await documentsApi.configureInviteLink(documentData.id, payload);
      onDocumentUpdated({
        ...documentData,
        inviteLink: data.inviteLink,
      });
      toast.success('Invite link settings updated');
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setLinkLoading(false);
    }
  };

  const handleCopyLink = async () => {
    if (!fullInviteUrl) return;
    try {
      await navigator.clipboard.writeText(fullInviteUrl);
      setCopied(true);
      toast.success('Invite link copied!');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Failed to copy link');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Share Document</h2>
            <p className="text-xs text-slate-500 truncate max-w-xs">{documentData?.title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="max-h-[75vh] space-y-6 overflow-y-auto p-6">
          {/* Invite by email */}
          {isAdmin && (
            <form onSubmit={handleInviteByEmail} className="space-y-2">
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">
                Invite by Email
              </label>
              <div className="flex gap-2">
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="colleague@example.com"
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                />
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-700 outline-none focus:border-indigo-500"
                >
                  <option value="editor">Editor</option>
                  <option value="viewer">Viewer</option>
                  <option value="admin">Admin</option>
                </select>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:opacity-60"
                >
                  <UserPlus className="h-4 w-4" />
                  <span>{submitting ? 'Adding...' : 'Invite'}</span>
                </button>
              </div>
            </form>
          )}

          {/* Collaborators List */}
          <div className="space-y-2.5">
            <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">
              People with Access
            </label>

            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {/* Owner */}
              {documentData?.owner && (
                <div className="flex items-center justify-between px-3.5 py-2.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white"
                      style={{ backgroundColor: documentData.owner.avatarColor || '#4F46E5' }}
                    >
                      {documentData.owner.name?.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900">
                        {documentData.owner.name}{' '}
                        {documentData.owner.id === currentUserId && (
                          <span className="text-xs text-slate-400">(You)</span>
                        )}
                      </p>
                      <p className="truncate text-xs text-slate-500">{documentData.owner.email}</p>
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700">
                    <Shield className="h-3 w-3" />
                    Admin
                  </span>
                </div>
              )}

              {/* Collaborators */}
              {(documentData?.collaborators || []).map((c) => {
                if (!c.user) return null;
                const isSelf = c.user.id === currentUserId;
                return (
                  <div key={c.user.id} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white"
                        style={{ backgroundColor: c.user.avatarColor || '#2563EB' }}
                      >
                        {c.user.name?.slice(0, 2).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-slate-900">
                          {c.user.name}{' '}
                          {isSelf && <span className="text-xs text-slate-400">(You)</span>}
                        </p>
                        <p className="truncate text-xs text-slate-500">{c.user.email}</p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {isAdmin ? (
                        <>
                          <select
                            value={c.role}
                            onChange={(e) => handleRoleChange(c.user.id, e.target.value)}
                            className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-medium text-slate-700 outline-none focus:border-indigo-500"
                          >
                            <option value="editor">Editor</option>
                            <option value="viewer">Viewer (Restrict)</option>
                            <option value="admin">Admin</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => handleRemoveCollaborator(c.user.id)}
                            title="Kick & revoke access"
                            className="rounded-md p-1.5 text-slate-400 transition hover:bg-red-50 hover:text-red-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      ) : (
                        <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium capitalize text-slate-700">
                          {c.role}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}

              {(documentData?.collaborators || []).length === 0 && (
                <div className="px-4 py-3 text-center text-xs text-slate-400">
                  No additional collaborators yet.
                </div>
              )}
            </div>
          </div>

          {/* Shareable Invite Link */}
          {isAdmin && (
            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Link2 className="h-4 w-4 text-indigo-600" />
                  <div>
                    <p className="text-sm font-semibold text-slate-900">Shareable Invite Link</p>
                    <p className="text-xs text-slate-500">
                      Anyone signed in with this link can join the document.
                    </p>
                  </div>
                </div>

                <label className="relative inline-flex cursor-pointer items-center">
                  <input
                    type="checkbox"
                    checked={Boolean(inviteLink.enabled)}
                    disabled={linkLoading}
                    onChange={(e) => handleUpdateInviteLink({ enabled: e.target.checked })}
                    className="peer sr-only"
                  />
                  <div className="peer h-6 w-11 rounded-full bg-slate-300 after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all peer-checked:bg-indigo-600 peer-checked:after:translate-x-full" />
                </label>
              </div>

              {inviteLink.enabled && (
                <div className="space-y-2.5 pt-1">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-slate-600">Link permission:</span>
                    <select
                      value={inviteLink.role || 'viewer'}
                      disabled={linkLoading}
                      onChange={(e) => handleUpdateInviteLink({ role: e.target.value })}
                      className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 outline-none focus:border-indigo-500"
                    >
                      <option value="viewer">Viewer (Read-only)</option>
                      <option value="editor">Editor (Can edit)</option>
                    </select>

                    <button
                      type="button"
                      disabled={linkLoading}
                      onClick={() => handleUpdateInviteLink({ regenerate: true })}
                      className="ml-auto inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Regenerate
                    </button>
                  </div>

                  {fullInviteUrl && (
                    <div className="flex gap-2">
                      <input
                        type="text"
                        readOnly
                        value={fullInviteUrl}
                        className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-600 outline-none"
                      />
                      <button
                        type="button"
                        onClick={handleCopyLink}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-slate-800"
                      >
                        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        <span>{copied ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

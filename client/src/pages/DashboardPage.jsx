import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  FilePlus2,
  FileText,
  Loader2,
  Search,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import Navbar from '../components/Navbar';
import { documentsApi, getErrorMessage } from '../services/api';
import { MARKDOWN_GUIDE_TEMPLATE } from '../utils/markdown';
import { formatRelativeTime } from '../utils/time';

const ROLE_STYLES = {
  admin: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  owner: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  editor: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  viewer: 'bg-slate-100 text-slate-700 border-slate-200',
};

export default function DashboardPage() {
  const navigate = useNavigate();
  const [documents, setDocuments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all'); // 'all' | 'owned' | 'shared'

  // Create Document Name Prompt Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newDocTitle, setNewDocTitle] = useState('');
  const [newDocTemplate, setNewDocTemplate] = useState(false);

  const fetchDocuments = useCallback(async () => {
    setLoading(true);
    try {
      const data = await documentsApi.list({ search, filter });
      setDocuments(data.documents || []);
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to fetch documents'));
    } finally {
      setLoading(false);
    }
  }, [search, filter]);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchDocuments();
    }, 180);
    return () => clearTimeout(timer);
  }, [fetchDocuments]);

  const openCreateModal = (withTemplate = false) => {
    setNewDocTemplate(withTemplate);
    setNewDocTitle(withTemplate ? 'Welcome Guide' : '');
    setShowCreateModal(true);
  };

  const handleConfirmCreate = async (e) => {
    e.preventDefault();
    const trimmedTitle = newDocTitle.trim();
    if (!trimmedTitle) {
      toast.error('Please enter a document name.');
      return;
    }

    setCreating(true);
    try {
      const data = await documentsApi.create({
        title: trimmedTitle,
        content: newDocTemplate ? MARKDOWN_GUIDE_TEMPLATE : '',
      });
      setShowCreateModal(false);
      setNewDocTitle('');
      navigate(`/documents/${data.document.id}`);
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not create document'));
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (e, doc) => {
    e.stopPropagation();
    if (!window.confirm(`Delete "${doc.title}" permanently? This cannot be undone.`)) {
      return;
    }
    try {
      await documentsApi.remove(doc.id);
      setDocuments((prev) => prev.filter((d) => d.id !== doc.id));
      toast.success('Document deleted');
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to delete document'));
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <Navbar />

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        {/* Header Row */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Your Workspace</h1>
            <p className="mt-1 text-sm text-slate-500">
              Create, share, and co-edit Markdown documents in real time.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={creating}
              onClick={() => openCreateModal(true)}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:opacity-60"
            >
              <Sparkles className="h-4 w-4 text-indigo-600" />
              <span>Markdown Template</span>
            </button>

            <button
              type="button"
              disabled={creating}
              onClick={() => openCreateModal(false)}
              className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-60"
            >
              {creating ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FilePlus2 className="h-4 w-4" />
              )}
              <span>New Document</span>
            </button>
          </div>
        </div>

        {/* Search & Filter Bar */}
        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search documents by title or content..."
              className="w-full rounded-xl border border-slate-300 bg-white py-2 pl-10 pr-4 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
            />
          </div>

          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
            {[
              { id: 'all', label: 'All Documents' },
              { id: 'owned', label: 'Owned by me' },
              { id: 'shared', label: 'Shared with me' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  filter === tab.id
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Document Grid */}
        <div className="mt-6">
          {loading ? (
            <div className="flex items-center justify-center py-24 text-slate-500">
              <Loader2 className="mr-2.5 h-5 w-5 animate-spin text-indigo-600" />
              <span className="text-sm font-medium">Loading documents...</span>
            </div>
          ) : documents.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-16 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                <FileText className="h-6 w-6" />
              </div>
              <h2 className="mt-4 text-base font-semibold text-slate-900">No documents found</h2>
              <p className="mt-1 max-w-sm text-sm text-slate-500">
                {search
                  ? 'Try clearing your search query or switching filters.'
                  : 'Create your first collaborative Markdown document to get started.'}
              </p>
              {!search && (
                <button
                  type="button"
                  onClick={() => openCreateModal(false)}
                  className="mt-5 inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                >
                  <FilePlus2 className="h-4 w-4" />
                  <span>Create Document</span>
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {documents.map((doc) => (
                <div
                  key={doc.id}
                  onClick={() => navigate(`/documents/${doc.id}`)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      navigate(`/documents/${doc.id}`);
                    }
                  }}
                  className="group flex cursor-pointer flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-md"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="line-clamp-1 text-base font-semibold text-slate-900 group-hover:text-indigo-600">
                        {doc.title}
                      </h3>
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold capitalize ${
                          ROLE_STYLES[doc.role] || ROLE_STYLES.viewer
                        }`}
                      >
                        {doc.role}
                      </span>
                    </div>

                    <p className="mt-2 line-clamp-2 min-h-[2.5rem] text-xs leading-relaxed text-slate-500">
                      {doc.snippet || 'Empty document — click to start writing...'}
                    </p>
                  </div>

                  <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-slate-500">
                    <div className="flex items-center gap-3">
                      <span className="inline-flex items-center gap-1" title="Collaborators">
                        <Users className="h-3.5 w-3.5 text-slate-400" />
                        {doc.collaboratorsCount + 1}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">
                        v{doc.currentVersionNumber}
                      </span>
                      <span>Updated {formatRelativeTime(doc.updatedAt)}</span>
                    </div>

                    {(doc.role === 'admin' || doc.role === 'owner') && (
                      <button
                        type="button"
                        onClick={(e) => handleDelete(e, doc)}
                        title="Delete document (Admin only)"
                        className="rounded-lg p-1.5 text-slate-400 opacity-0 transition hover:bg-red-50 hover:text-red-600 group-hover:opacity-100"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </main>

      {/* Create New Document Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                  {newDocTemplate ? (
                    <Sparkles className="h-5 w-5" />
                  ) : (
                    <FilePlus2 className="h-5 w-5" />
                  )}
                </div>
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Create New Document</h2>
                  <p className="text-xs text-slate-500">
                    Give your document a name before opening the editor.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmCreate} className="space-y-4 p-6">
              <div>
                <label
                  htmlFor="new-doc-title"
                  className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-600"
                >
                  Document Name
                </label>
                <input
                  id="new-doc-title"
                  type="text"
                  autoFocus
                  required
                  maxLength={160}
                  value={newDocTitle}
                  onChange={(e) => setNewDocTitle(e.target.value)}
                  placeholder="e.g. System Architecture Spec"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                />
              </div>

              <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={newDocTemplate}
                  onChange={(e) => setNewDocTemplate(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>Start with Markdown starter template</span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating || !newDocTitle.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-60"
                >
                  {creating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FilePlus2 className="h-3.5 w-3.5" />
                  )}
                  <span>{creating ? 'Creating...' : 'Create Document'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

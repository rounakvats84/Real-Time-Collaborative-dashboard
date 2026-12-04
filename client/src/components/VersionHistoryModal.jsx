import { useEffect, useState } from 'react';
import { Columns, Eye, GitCompare, History, Loader2, RotateCcw, Rows, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { getErrorMessage, versionsApi } from '../services/api';
import { formatRelativeTime, formatTimestamp } from '../utils/time';
import DiffViewer from './DiffViewer';
import MarkdownPreview from './MarkdownPreview';

const TYPE_BADGES = {
  checkpoint: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  rollback: 'bg-amber-50 text-amber-700 border-amber-200',
  compaction: 'bg-teal-50 text-teal-700 border-teal-200',
  auto: 'bg-slate-100 text-slate-600 border-slate-200',
};

export default function VersionHistoryModal({
  documentId,
  isAdmin = false,
  onClose,
  onRolledBack,
}) {
  const [versions, setVersions] = useState([]);
  const [loadingList, setLoadingList] = useState(true);
  const [baseId, setBaseId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [versionCache, setVersionCache] = useState({});
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [viewMode, setViewMode] = useState('side-by-side'); // 'side-by-side' | 'inline' | 'preview'
  const [rollingBack, setRollingBack] = useState(false);
  const [confirmRollback, setConfirmRollback] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function fetchVersions() {
      setLoadingList(true);
      try {
        const data = await versionsApi.list(documentId);
        if (cancelled) return;
        const list = data.versions || [];
        setVersions(list);
        if (list.length >= 2) {
          setTargetId(list[0].id);
          setBaseId(list[1].id);
        } else if (list.length === 1) {
          setTargetId(list[0].id);
          setBaseId(list[0].id);
        }
      } catch (err) {
        if (!cancelled) {
          toast.error(getErrorMessage(err, 'Failed to load version history'));
        }
      } finally {
        if (!cancelled) setLoadingList(false);
      }
    }

    fetchVersions();
    return () => {
      cancelled = true;
    };
  }, [documentId]);

  useEffect(() => {
    let cancelled = false;

    async function loadSelectedContent() {
      const idsToLoad = [baseId, targetId].filter(
        (id) => id && !versionCache[id]
      );
      if (!idsToLoad.length) return;

      setLoadingDiff(true);
      try {
        const results = await Promise.all(
          idsToLoad.map((id) => versionsApi.get(documentId, id))
        );
        if (cancelled) return;
        setVersionCache((prev) => {
          const next = { ...prev };
          for (const res of results) {
            if (res?.version) {
              next[res.version.id] = res.version;
            }
          }
          return next;
        });
      } catch (err) {
        if (!cancelled) {
          toast.error(getErrorMessage(err, 'Failed to load version content'));
        }
      } finally {
        if (!cancelled) setLoadingDiff(false);
      }
    }

    loadSelectedContent();
    return () => {
      cancelled = true;
    };
  }, [documentId, baseId, targetId, versionCache]);

  const baseVersion = versionCache[baseId];
  const targetVersion = versionCache[targetId];
  const targetMeta = versions.find((v) => v.id === targetId);

  const handleSelectSidebarVersion = (versionId, idx) => {
    setConfirmRollback(false);
    setTargetId(versionId);
    // Compare against the immediately older version if available
    if (versions[idx + 1]) {
      setBaseId(versions[idx + 1].id);
    } else {
      setBaseId(versionId);
    }
  };

  const handleRollback = async () => {
    if (!targetId) return;
    setRollingBack(true);
    try {
      const data = await versionsApi.rollback(documentId, targetId);
      toast.success(`Restored to v${targetMeta?.versionNumber || ''}`);
      onRolledBack?.(data);
      onClose();
    } catch (err) {
      toast.error(getErrorMessage(err, 'Rollback failed'));
    } finally {
      setRollingBack(false);
      setConfirmRollback(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 sm:p-6 backdrop-blur-sm">
      <div className="flex h-[88vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
              <History className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-slate-900">Version History & Diff</h2>
              <p className="text-xs text-slate-500">
                Compare snapshots side-by-side or inline, and restore any prior version.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex flex-1 overflow-hidden">
          {/* Version Sidebar */}
          <aside className="w-72 shrink-0 overflow-y-auto border-r border-slate-200 bg-slate-50 p-3">
            <div className="mb-2 px-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Snapshots ({versions.length})
            </div>

            {loadingList ? (
              <div className="flex items-center justify-center py-12 text-slate-500">
                <Loader2 className="h-5 w-5 animate-spin" />
              </div>
            ) : versions.length === 0 ? (
              <p className="px-2 py-8 text-center text-xs text-slate-500">
                No version snapshots saved yet.
              </p>
            ) : (
              <div className="space-y-2">
                {versions.map((v, idx) => {
                  const isTarget = v.id === targetId;
                  const isBase = v.id === baseId;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => handleSelectSidebarVersion(v.id, idx)}
                      className={`w-full rounded-xl border p-3 text-left transition ${
                        isTarget
                          ? 'border-indigo-500 bg-white shadow-sm ring-1 ring-indigo-500'
                          : isBase
                          ? 'border-slate-300 bg-white/80'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-slate-900">
                          v{v.versionNumber}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold capitalize ${
                            TYPE_BADGES[v.type] || TYPE_BADGES.auto
                          }`}
                        >
                          {v.type}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-xs font-medium text-slate-800">{v.label}</p>
                      <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                        <span className="truncate">{v.createdBy?.name || 'Unknown'}</span>
                        <span title={formatTimestamp(v.createdAt)}>
                          {formatRelativeTime(v.createdAt)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </aside>

          {/* Main Comparison & Actions Pane */}
          <div className="flex flex-1 flex-col overflow-hidden bg-slate-50/40">
            {/* Comparison Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <GitCompare className="h-4 w-4 text-slate-400" />
                <span className="font-medium text-slate-600">Base:</span>
                <select
                  value={baseId}
                  onChange={(e) => setBaseId(e.target.value)}
                  className="max-w-[180px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 outline-none focus:border-indigo-500"
                >
                  {versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.versionNumber} — {v.label}
                    </option>
                  ))}
                </select>

                <span className="font-medium text-slate-400">→</span>

                <span className="font-medium text-slate-600">Target:</span>
                <select
                  value={targetId}
                  onChange={(e) => {
                    setTargetId(e.target.value);
                    setConfirmRollback(false);
                  }}
                  className="max-w-[180px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 outline-none focus:border-indigo-500"
                >
                  {versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.versionNumber} — {v.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2">
                {/* View mode toggle */}
                <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
                  <button
                    type="button"
                    onClick={() => setViewMode('side-by-side')}
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                      viewMode === 'side-by-side'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Columns className="h-3.5 w-3.5" />
                    <span>Side-by-Side</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('inline')}
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                      viewMode === 'inline'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Rows className="h-3.5 w-3.5" />
                    <span>Inline</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('preview')}
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                      viewMode === 'preview'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    <span>Preview Target</span>
                  </button>
                </div>

                {/* One-click Rollback (Document Admin Only) */}
                {isAdmin && targetMeta ? (
                  confirmRollback ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={rollingBack}
                        onClick={handleRollback}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-60"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>{rollingBack ? 'Restoring...' : `Confirm Restore v${targetMeta.versionNumber}`}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRollback(false)}
                        className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmRollback(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Restore v{targetMeta.versionNumber}</span>
                    </button>
                  )
                ) : (
                  <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-500">
                    Read-only history (Admin required to restore)
                  </span>
                )}
              </div>
            </div>

            {/* Diff / Preview Area */}
            <div className="flex-1 overflow-hidden p-4">
              {loadingDiff || !targetVersion ? (
                <div className="flex h-full items-center justify-center text-slate-500">
                  <Loader2 className="mr-2 h-5 w-5 animate-spin text-indigo-600" />
                  <span className="text-sm">Loading snapshot comparison...</span>
                </div>
              ) : viewMode === 'preview' ? (
                <div className="h-full overflow-hidden rounded-xl border border-slate-200">
                  <MarkdownPreview content={targetVersion.content} />
                </div>
              ) : (
                <DiffViewer
                  baseText={baseVersion?.content ?? ''}
                  targetText={targetVersion?.content ?? ''}
                  mode={viewMode}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

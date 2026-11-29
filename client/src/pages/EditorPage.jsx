import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  BookmarkPlus,
  CheckCircle2,
  Columns,
  Download,
  Edit3,
  Eye,
  History,
  Loader2,
  Share2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../context/AuthContext';
import { documentsApi, getErrorMessage, versionsApi } from '../services/api';
import { createSocketClient } from '../services/socket';
import { adjustSelection } from '../utils/cursorSync';
import {
  exportAsHtml,
  exportAsMarkdown,
  insertBlock,
  prefixLines,
  wrapSelection,
} from '../utils/markdown';
import CheckpointModal from '../components/CheckpointModal';
import CollaboratorAvatars from '../components/CollaboratorAvatars';
import MarkdownEditor from '../components/MarkdownEditor';
import MarkdownPreview from '../components/MarkdownPreview';
import MarkdownToolbar from '../components/MarkdownToolbar';
import ShareModal from '../components/ShareModal';
import VersionHistoryModal from '../components/VersionHistoryModal';

export default function EditorPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user, token } = useAuth();

  const [documentData, setDocumentData] = useState(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [role, setRole] = useState('viewer');
  const [versionNumber, setVersionNumber] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [connected, setConnected] = useState(false);
  const [socketId, setSocketId] = useState(null);
  const [saveState, setSaveState] = useState('saved'); // 'saved' | 'saving'
  const [activeUsers, setActiveUsers] = useState([]);

  const [viewMode, setViewMode] = useState('split'); // 'edit' | 'split' | 'preview'
  const [showShareModal, setShowShareModal] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [showCheckpointModal, setShowCheckpointModal] = useState(false);
  const [savingCheckpoint, setSavingCheckpoint] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);

  const socketRef = useRef(null);
  const textareaRef = useRef(null);
  const previewRef = useRef(null);
  const contentRef = useRef(content);
  const typingTimerRef = useRef(null);
  const isTypingRef = useRef(false);
  const saveTimeoutRef = useRef(null);

  useEffect(() => {
    contentRef.current = content;
  }, [content]);

  const canEdit = role === 'owner' || role === 'editor';

  // Fetch initial document metadata
  useEffect(() => {
    let cancelled = false;

    async function loadDocument() {
      setLoading(true);
      setLoadError('');
      try {
        const data = await documentsApi.get(id);
        if (cancelled) return;
        const doc = data.document;
        setDocumentData(doc);
        setTitle(doc.title || 'Untitled Document');
        setContent(doc.content || '');
        setRole(doc.role || 'viewer');
        setVersionNumber(doc.currentVersionNumber || 1);
      } catch (err) {
        if (!cancelled) {
          setLoadError(getErrorMessage(err, 'Unable to load this document.'));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadDocument();
    return () => {
      cancelled = true;
    };
  }, [id]);

  // Connect Socket.io room
  useEffect(() => {
    if (!token || !id || loadError) return undefined;

    const socket = createSocketClient(token);
    socketRef.current = socket;

    socket.on('connect', () => {
      setConnected(true);
      setSocketId(socket.id);
      socket.emit('doc:join', { documentId: id });
    });

    socket.on('disconnect', () => {
      setConnected(false);
    });

    socket.on('doc:joined', (payload) => {
      if (payload.documentId !== id) return;
      setTitle(payload.title || 'Untitled Document');
      setContent(payload.content ?? '');
      contentRef.current = payload.content ?? '';
      setVersionNumber(payload.versionNumber || 1);
      setRole(payload.role || 'viewer');
      setActiveUsers(payload.users || []);
    });

    socket.on('presence:update', ({ users }) => {
      setActiveUsers(users || []);
    });

    socket.on('doc:update', ({ content: incomingContent, socketId: senderSocketId, cursor }) => {
      const prevContent = contentRef.current;
      const el = textareaRef.current;
      let nextSelection = null;

      if (el && document.activeElement === el) {
        nextSelection = adjustSelection(
          prevContent,
          incomingContent,
          el.selectionStart,
          el.selectionEnd
        );
      }

      contentRef.current = incomingContent;
      setContent(incomingContent);

      if (cursor && senderSocketId) {
        setActiveUsers((prev) =>
          prev.map((u) => (u.socketId === senderSocketId ? { ...u, cursor } : u))
        );
      }

      if (nextSelection && el) {
        requestAnimationFrame(() => {
          el.selectionStart = nextSelection.selStart;
          el.selectionEnd = nextSelection.selEnd;
        });
      }
    });

    socket.on('doc:title-updated', ({ title: updatedTitle }) => {
      setTitle(updatedTitle);
      setDocumentData((prev) => (prev ? { ...prev, title: updatedTitle } : prev));
    });

    socket.on('cursor:updated', ({ socketId: remoteSocketId, cursor }) => {
      setActiveUsers((prev) =>
        prev.map((u) => (u.socketId === remoteSocketId ? { ...u, cursor } : u))
      );
    });

    socket.on('typing:updated', ({ socketId: remoteSocketId, isTyping }) => {
      setActiveUsers((prev) =>
        prev.map((u) => (u.socketId === remoteSocketId ? { ...u, isTyping } : u))
      );
    });

    socket.on('doc:rolled-back', ({ title: restoredTitle, content: restoredContent, versionNumber: nextVer, restoredFromVersion, restoredBy }) => {
      setTitle(restoredTitle);
      setContent(restoredContent);
      contentRef.current = restoredContent;
      setVersionNumber(nextVer);
      toast.success(
        `${restoredBy?.name || 'A collaborator'} restored v${restoredFromVersion}`
      );
    });

    socket.on('doc:permission-updated', ({ userId, role: nextRole }) => {
      if (userId === user?.id) {
        setRole(nextRole);
        toast(`Your access level changed to ${nextRole}`);
      }
    });

    socket.on('doc:access-revoked', ({ userId }) => {
      if (userId === user?.id) {
        toast.error('Your access to this document was revoked.');
        navigate('/', { replace: true });
      }
    });

    socket.on('doc:deleted', () => {
      toast.error('This document was deleted by the owner.');
      navigate('/', { replace: true });
    });

    socket.on('doc:error', ({ message }) => {
      toast.error(message);
    });

    socket.connect();

    return () => {
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
      socket.emit('doc:leave', { documentId: id });
      socket.disconnect();
      socketRef.current = null;
    };
  }, [id, token, loadError, user?.id, navigate]);

  const markSaving = useCallback(() => {
    setSaveState('saving');
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    saveTimeoutRef.current = setTimeout(() => {
      setSaveState('saved');
    }, 1700);
  }, []);

  const handleContentChange = useCallback(
    (nextContent, cursor = null) => {
      if (!canEdit) return;
      setContent(nextContent);
      contentRef.current = nextContent;
      markSaving();

      const socket = socketRef.current;
      if (socket?.connected) {
        socket.emit('doc:edit', { documentId: id, content: nextContent, cursor });

        if (!isTypingRef.current) {
          isTypingRef.current = true;
          socket.emit('typing:start', { documentId: id });
        }
        if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
        typingTimerRef.current = setTimeout(() => {
          isTypingRef.current = false;
          socket.emit('typing:stop', { documentId: id });
        }, 1200);
      }
    },
    [canEdit, id, markSaving]
  );

  const handleCursorMove = useCallback(
    (cursor) => {
      const socket = socketRef.current;
      if (socket?.connected) {
        socket.emit('cursor:move', { documentId: id, cursor });
      }
    },
    [id]
  );

  const handleTitleChange = (e) => {
    if (!canEdit) return;
    const nextTitle = e.target.value;
    setTitle(nextTitle);
    markSaving();
    socketRef.current?.emit('doc:title', { documentId: id, title: nextTitle });
  };

  const handleToolbarAction = (action) => {
    if (!canEdit || !textareaRef.current) return;
    const el = textareaRef.current;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const current = contentRef.current;

    let result;
    switch (action) {
      case 'bold':
        result = wrapSelection(current, start, end, '**', '**', 'bold text');
        break;
      case 'italic':
        result = wrapSelection(current, start, end, '*', '*', 'italic text');
        break;
      case 'strike':
        result = wrapSelection(current, start, end, '~~', '~~', 'strikethrough');
        break;
      case 'code':
        result = wrapSelection(current, start, end, '`', '`', 'code');
        break;
      case 'h1':
        result = prefixLines(current, start, end, '# ');
        break;
      case 'h2':
        result = prefixLines(current, start, end, '## ');
        break;
      case 'h3':
        result = prefixLines(current, start, end, '### ');
        break;
      case 'ul':
        result = prefixLines(current, start, end, '- ');
        break;
      case 'ol':
        result = prefixLines(current, start, end, '1. ');
        break;
      case 'task':
        result = prefixLines(current, start, end, '- [ ] ');
        break;
      case 'quote':
        result = prefixLines(current, start, end, '> ');
        break;
      case 'codeblock':
        result = insertBlock(current, start, end, '```javascript\n// code here\n```\n', 3);
        break;
      case 'link':
        result = wrapSelection(current, start, end, '[', '](https://example.com)', 'link text');
        break;
      case 'table':
        result = insertBlock(
          current,
          start,
          end,
          '| Column 1 | Column 2 |\n| --- | --- |\n| Cell 1 | Cell 2 |\n'
        );
        break;
      case 'hr':
        result = insertBlock(current, start, end, '---\n');
        break;
      default:
        return;
    }

    handleContentChange(result.text);
    requestAnimationFrame(() => {
      el.focus();
      el.selectionStart = result.selStart;
      el.selectionEnd = result.selEnd;
    });
  };

  const handleSaveCheckpoint = async (label) => {
    setSavingCheckpoint(true);
    try {
      const data = await versionsApi.createCheckpoint(id, label);
      setVersionNumber(data.version.versionNumber);
      setShowCheckpointModal(false);
      toast.success(`Saved checkpoint v${data.version.versionNumber}`);
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to save checkpoint'));
    } finally {
      setSavingCheckpoint(false);
    }
  };

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-slate-50">
        <div className="flex items-center gap-2.5 text-slate-600">
          <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
          <span className="text-sm font-medium">Opening document...</span>
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex h-screen flex-col items-center justify-center bg-slate-50 p-4 text-center">
        <div className="max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
          <h1 className="text-lg font-semibold text-slate-900">Cannot Open Document</h1>
          <p className="mt-2 text-sm text-slate-600">{loadError}</p>
          <Link
            to="/"
            className="mt-5 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back to Workspace</span>
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col bg-slate-100">
      {/* Top Editor Header */}
      <header className="z-20 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2.5 shadow-sm">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Link
            to="/"
            title="Back to dashboard"
            className="rounded-lg border border-slate-200 p-2 text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>

          <div className="min-w-0 flex-1 max-w-md">
            <input
              type="text"
              value={title}
              readOnly={!canEdit}
              onChange={handleTitleChange}
              placeholder="Untitled Document"
              className="w-full truncate rounded-lg border border-transparent px-2 py-1 text-base font-semibold text-slate-900 outline-none transition hover:border-slate-200 focus:border-indigo-400 focus:bg-slate-50"
            />
            <div className="flex items-center gap-2.5 px-2 text-[11px] text-slate-500">
              <span className="inline-flex items-center gap-1">
                {connected ? (
                  <>
                    <Wifi className="h-3 w-3 text-emerald-500" />
                    <span className="text-emerald-700 font-medium">Live</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="h-3 w-3 text-amber-500" />
                    <span className="text-amber-700 font-medium">Reconnecting...</span>
                  </>
                )}
              </span>
              <span>•</span>
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 className="h-3 w-3 text-slate-400" />
                {saveState === 'saving' ? 'Saving...' : 'All changes saved'}
              </span>
              <span>•</span>
              <span className="font-mono">v{versionNumber}</span>
              <span>•</span>
              <span className="capitalize font-medium text-indigo-600">{role}</span>
            </div>
          </div>
        </div>

        {/* Right Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          <CollaboratorAvatars users={activeUsers} currentUserId={user?.id} />

          {/* View Mode Switcher */}
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('edit')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                viewMode === 'edit'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Edit3 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Edit</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('split')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                viewMode === 'split'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Columns className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Split</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('preview')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                viewMode === 'preview'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Eye className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Preview</span>
            </button>
          </div>

          {canEdit && (
            <button
              type="button"
              onClick={() => setShowCheckpointModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
            >
              <BookmarkPlus className="h-3.5 w-3.5 text-indigo-600" />
              <span className="hidden md:inline">Checkpoint</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowHistoryModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
          >
            <History className="h-3.5 w-3.5 text-slate-600" />
            <span className="hidden md:inline">History</span>
          </button>

          {/* Export Dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowExportMenu((prev) => !prev)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5 text-slate-600" />
              <span className="hidden md:inline">Export</span>
            </button>
            {showExportMenu && (
              <div
                onMouseLeave={() => setShowExportMenu(false)}
                className="absolute right-0 top-10 z-40 w-44 rounded-xl border border-slate-200 bg-white py-1.5 shadow-lg"
              >
                <button
                  type="button"
                  onClick={() => {
                    exportAsMarkdown(title, content);
                    setShowExportMenu(false);
                  }}
                  className="flex w-full items-center justify-between px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <span>Markdown</span>
                  <span className="font-mono text-[11px] text-slate-400">.md</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    exportAsHtml(title, previewRef.current?.innerHTML || '');
                    setShowExportMenu(false);
                  }}
                  className="flex w-full items-center justify-between px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <span>Styled HTML</span>
                  <span className="font-mono text-[11px] text-slate-400">.html</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setShowShareModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-700"
          >
            <Share2 className="h-3.5 w-3.5" />
            <span>Share</span>
          </button>
        </div>
      </header>

      {/* Formatting Toolbar */}
      {viewMode !== 'preview' && (
        <MarkdownToolbar onAction={handleToolbarAction} readOnly={!canEdit} />
      )}

      {/* Workspace Split/Single Panes */}
      <div className="flex flex-1 overflow-hidden">
        {viewMode !== 'preview' && (
          <div
            className={`h-full overflow-hidden ${
              viewMode === 'split' ? 'w-1/2 border-r border-slate-200' : 'w-full'
            }`}
          >
            <MarkdownEditor
              textareaRef={textareaRef}
              content={content}
              onChange={handleContentChange}
              onCursorMove={handleCursorMove}
              readOnly={!canEdit}
              remoteUsers={activeUsers}
              currentSocketId={socketId}
            />
          </div>
        )}

        {viewMode !== 'edit' && (
          <div className={`h-full overflow-hidden ${viewMode === 'split' ? 'w-1/2' : 'w-full'}`}>
            <MarkdownPreview ref={previewRef} content={content} />
          </div>
        )}

        {/* Hidden preview mount when in Edit-only mode so HTML export always has rendered DOM */}
        {viewMode === 'edit' && (
          <div className="hidden" aria-hidden="true">
            <MarkdownPreview ref={previewRef} content={content} />
          </div>
        )}
      </div>

      {/* Modals */}
      {showShareModal && documentData && (
        <ShareModal
          documentData={documentData}
          currentUserId={user?.id}
          onClose={() => setShowShareModal(false)}
          onDocumentUpdated={(updated) => setDocumentData(updated)}
        />
      )}

      {showCheckpointModal && (
        <CheckpointModal
          saving={savingCheckpoint}
          onSave={handleSaveCheckpoint}
          onClose={() => setShowCheckpointModal(false)}
        />
      )}

      {showHistoryModal && (
        <VersionHistoryModal
          documentId={id}
          canEdit={canEdit}
          onClose={() => setShowHistoryModal(false)}
          onRolledBack={(data) => {
            if (data?.document) {
              setTitle(data.document.title);
              setContent(data.document.content);
              contentRef.current = data.document.content;
              setVersionNumber(data.document.currentVersionNumber);
            }
          }}
        />
      )}
    </div>
  );
}

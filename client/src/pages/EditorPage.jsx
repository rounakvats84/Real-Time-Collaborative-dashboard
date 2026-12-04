import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import * as Y from 'yjs';
import { IndexeddbPersistence, clearDocument } from 'y-indexeddb';
import {
  ArrowLeft,
  BookmarkPlus,
  Check,
  CheckCircle2,
  Columns,
  Download,
  Edit3,
  Eye,
  History,
  Loader2,
  Lock,
  Pencil,
  Share2,
  ShieldAlert,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../context/AuthContext';
import { documentsApi, getErrorMessage, versionsApi } from '../services/api';
import { createSocketClient } from '../services/socket';
import {
  applyTextDiffToYText,
  isNonEmptyUpdate,
  toUint8Array,
} from '../utils/yjsSync';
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

const AWARENESS_THROTTLE_MS = 60;
const IDB_SYNC_TIMEOUT_MS = 1500;

function isAdminRole(role) {
  return role === 'admin' || role === 'owner';
}

function canEditRole(role) {
  return isAdminRole(role) || role === 'editor';
}

function getIdbName(docId) {
  return `collabmd-doc-${docId}`;
}

function getEpochStorageKey(docId) {
  return `collabmd_epoch_${docId}`;
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(resolve, ms)),
  ]);
}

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
  const [accessRevoked, setAccessRevoked] = useState({ revoked: false, reason: '' });

  // Explicit Admin-only Rename state
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [savingRename, setSavingRename] = useState(false);

  const [connected, setConnected] = useState(false);
  const [syncStatus, setSyncStatus] = useState('connecting'); // 'connecting' | 'synced' | 'syncing' | 'offline'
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
  const ydocRef = useRef(null);
  const yTextRef = useRef(null);
  const hasHydratedRef = useRef(false);
  const latestCursorRef = useRef({ line: 1, column: 1, offset: 0 });
  const latestSelectionRef = useRef(null);
  const lastAwarenessSentRef = useRef(0);
  const awarenessTimerRef = useRef(null);
  const roleRef = useRef(role);

  const textareaRef = useRef(null);
  const previewRef = useRef(null);
  const contentRef = useRef(content);
  const typingTimerRef = useRef(null);
  const isTypingRef = useRef(false);
  const saveTimeoutRef = useRef(null);

  useEffect(() => {
    contentRef.current = content;
  }, [content]);

  useEffect(() => {
    roleRef.current = role;
  }, [role]);

  const isAdmin = isAdminRole(role);
  const canEdit = canEditRole(role);

  // Fetch initial document metadata (never clobber already-hydrated Y.Doc content)
  useEffect(() => {
    let cancelled = false;

    async function loadDocument() {
      setLoading(true);
      setLoadError('');
      setAccessRevoked({ revoked: false, reason: '' });
      setIsRenaming(false);
      try {
        const data = await documentsApi.get(id);
        if (cancelled) return;
        const doc = data.document;
        setDocumentData(doc);
        setTitle(doc.title || 'Untitled Document');
        if (!hasHydratedRef.current) {
          setContent(doc.content || '');
        }
        setRole(doc.role || 'viewer');
        setVersionNumber(doc.currentVersionNumber || 1);
      } catch (err) {
        if (!cancelled) {
          if (err?.response?.status === 403) {
            setAccessRevoked({
              revoked: true,
              reason: getErrorMessage(err, 'You do not have access to this document.'),
            });
          } else {
            setLoadError(getErrorMessage(err, 'Unable to load this document.'));
          }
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

  // Connect Yjs Doc + y-indexeddb + Socket.io room
  // IMPORTANT: All Y.Doc / IndexeddbPersistence instances are scoped to THIS effect run
  // so React 18 StrictMode double-mount cleanup can NEVER destroy the active mount's Y.Doc!
  useEffect(() => {
    if (!token || !id || loadError || accessRevoked.revoked) return undefined;

    let disposed = false;
    let localYDoc = null;
    let localYText = null;
    let localPersistence = null;

    hasHydratedRef.current = false;
    setSyncStatus('connecting');

    const socket = createSocketClient(token);
    socketRef.current = socket;

    const captureRelativeSelection = () => {
      const el = textareaRef.current;
      if (!el || !localYText || document.activeElement !== el) return null;
      return {
        start: Y.createRelativePositionFromTypeIndex(localYText, el.selectionStart),
        end: Y.createRelativePositionFromTypeIndex(localYText, el.selectionEnd),
      };
    };

    const restoreRelativeSelection = (relSel) => {
      const el = textareaRef.current;
      if (!relSel || !el || !localYDoc) return;
      const targetDoc = localYDoc;
      requestAnimationFrame(() => {
        if (disposed || localYDoc !== targetDoc) return;
        const absStart = Y.createAbsolutePositionFromRelativePosition(relSel.start, targetDoc);
        const absEnd = Y.createAbsolutePositionFromRelativePosition(relSel.end, targetDoc);
        if (absStart && absEnd) {
          el.selectionStart = absStart.index;
          el.selectionEnd = absEnd.index;
        }
      });
    };

    const onYTextChange = () => {
      if (disposed || !localYText) return;
      const text = localYText.toString();
      contentRef.current = text;
      setContent(text);
    };

    const onYDocUpdate = (update, origin) => {
      if (disposed || origin !== 'local') return;
      if (!canEditRole(roleRef.current)) return;

      if (socket.connected && isNonEmptyUpdate(update)) {
        socket.emit('doc:update', {
          documentId: id,
          update,
        });
      } else if (!socket.connected) {
        setSyncStatus('offline');
      }
    };

    const attachLocalYDoc = (nextYDoc) => {
      const nextYText = nextYDoc.getText('content');
      localYDoc = nextYDoc;
      localYText = nextYText;
      ydocRef.current = nextYDoc;
      yTextRef.current = nextYText;
      nextYText.observe(onYTextChange);
      nextYDoc.on('update', onYDocUpdate);
      return nextYText;
    };

    /**
     * Synchronously captures and detaches ONLY this effect's local Y.Doc & IndexedDB handle
     * before any async teardown, preventing StrictMode unmount races.
     */
    const detachLocalYDoc = () => {
      const docToDestroy = localYDoc;
      const textToUnobserve = localYText;
      const persToDestroy = localPersistence;

      localYDoc = null;
      localYText = null;
      localPersistence = null;

      if (ydocRef.current === docToDestroy) {
        ydocRef.current = null;
      }
      if (yTextRef.current === textToUnobserve) {
        yTextRef.current = null;
      }

      if (textToUnobserve) {
        textToUnobserve.unobserve(onYTextChange);
      }
      if (docToDestroy) {
        docToDestroy.off('update', onYDocUpdate);
      }

      return (async () => {
        if (persToDestroy) {
          try {
            await persToDestroy.destroy();
          } catch {
            // ignore cleanup errors
          }
        }
        if (docToDestroy) {
          try {
            docToDestroy.destroy();
          } catch {
            // ignore cleanup errors
          }
        }
      })();
    };

    /**
     * Wipes local IndexedDB cache and replaces the active Y.Doc with authoritative
     * server state (used for offline reconnect RBAC guard and epoch resets).
     */
    const replaceLocalDocWithAuthoritative = async (authoritativeBytes, nextEpoch) => {
      await detachLocalYDoc();
      try {
        await clearDocument(getIdbName(id));
      } catch {
        // ignore if IDB unavailable
      }
      if (disposed) return;

      const freshDoc = new Y.Doc();
      const freshText = attachLocalYDoc(freshDoc);
      try {
        const freshPersistence = new IndexeddbPersistence(getIdbName(id), freshDoc);
        localPersistence = freshPersistence;
        await withTimeout(freshPersistence.whenSynced, IDB_SYNC_TIMEOUT_MS);
      } catch {
        // continue in-memory if IDB unavailable
      }
      if (disposed) return;

      if (authoritativeBytes) {
        Y.applyUpdate(freshDoc, authoritativeBytes, 'remote');
      }

      if (typeof nextEpoch === 'number') {
        try {
          localStorage.setItem(getEpochStorageKey(id), String(nextEpoch));
        } catch {
          // ignore
        }
      }

      const text = freshText.toString();
      contentRef.current = text;
      setContent(text);
    };

    const emitJoinRoom = () => {
      if (disposed || !socket.connected || !localYDoc) return;
      socket.emit('doc:join', {
        documentId: id,
        stateVector: Y.encodeStateVector(localYDoc),
      });
    };

    socket.on('connect', () => {
      if (disposed) return;
      setConnected(true);
      setSocketId(socket.id);
      if (hasHydratedRef.current) {
        setSyncStatus('syncing');
      }
      emitJoinRoom();
    });

    socket.on('connect_error', (err) => {
      if (disposed) return;
      console.error('[Socket] connect_error:', err?.message || err);
      setConnected(false);
      setSyncStatus('offline');
    });

    socket.on('disconnect', () => {
      if (disposed) return;
      setConnected(false);
      setSyncStatus('offline');
    });

    socket.on('doc:joined', async (payload) => {
      if (disposed || payload.documentId !== id) return;
      if (!localYDoc || !localYText) return;

      const joinedRole = payload.role || 'viewer';
      const incomingUpdate = toUint8Array(payload.yjsUpdate);
      const serverSv = toUint8Array(payload.serverStateVector);
      const storedEpoch = Number(localStorage.getItem(getEpochStorageKey(id)) || 0);
      const serverEpoch = Number(payload.docEpoch || 1);

      const epochChanged = storedEpoch > 0 && storedEpoch !== serverEpoch;
      const localUnacceptedDiff =
        !canEditRole(joinedRole) && serverSv
          ? Y.encodeStateAsUpdate(localYDoc, serverSv)
          : null;
      const hasUnacceptedOfflineEdits = isNonEmptyUpdate(localUnacceptedDiff);

      if (epochChanged || hasUnacceptedOfflineEdits) {
        await replaceLocalDocWithAuthoritative(incomingUpdate, serverEpoch);
        if (hasUnacceptedOfflineEdits) {
          toast.error('Your offline edits were discarded because your access is now Read-Only.');
        }
      } else {
        const relSel = hasHydratedRef.current ? captureRelativeSelection() : null;
        if (incomingUpdate) {
          Y.applyUpdate(localYDoc, incomingUpdate, 'remote');
        } else if (!hasHydratedRef.current && typeof payload.content === 'string') {
          applyTextDiffToYText(localYText, payload.content, 'remote');
        }
        if (relSel) {
          restoreRelativeSelection(relSel);
        }

        try {
          localStorage.setItem(getEpochStorageKey(id), String(serverEpoch));
        } catch {
          // ignore
        }

        // Push any offline edits buffered in IndexedDB while disconnected (Editors & Admins only)
        if (serverSv && canEditRole(joinedRole)) {
          const clientDiff = Y.encodeStateAsUpdate(localYDoc, serverSv);
          if (isNonEmptyUpdate(clientDiff)) {
            socket.emit('doc:update', {
              documentId: id,
              update: clientDiff,
            });
          }
        }
      }

      if (disposed) return;

      hasHydratedRef.current = true;
      roleRef.current = joinedRole;
      const hydratedText = localYText?.toString() ?? '';
      contentRef.current = hydratedText;
      setContent(hydratedText);
      setTitle(payload.title || 'Untitled Document');
      setVersionNumber(payload.versionNumber || 1);
      setRole(joinedRole);
      setDocumentData((prev) =>
        prev ? { ...prev, role: joinedRole, title: payload.title || prev.title } : prev
      );
      setActiveUsers(payload.users || []);
      setSyncStatus('synced');

      // Broadcast initial cursor position so remote collaborators immediately see our marker
      socket.emit('awareness:update', {
        documentId: id,
        cursor: latestCursorRef.current,
        selection: latestSelectionRef.current,
        isTyping: false,
      });
    });

    socket.on('presence:update', ({ documentId: eventDocId, users }) => {
      if (disposed || (eventDocId && eventDocId !== id)) return;
      setActiveUsers(users || []);
    });

    const handleIncomingCrdtUpdate = ({ documentId: eventDocId, update, socketId: senderSocketId }) => {
      if (disposed || (eventDocId && eventDocId !== id)) return;
      if (senderSocketId && senderSocketId === socket.id) return;
      if (!localYDoc) return;
      const bytes = toUint8Array(update);
      if (!bytes) return;

      const relSel = captureRelativeSelection();
      Y.applyUpdate(localYDoc, bytes, 'remote');
      restoreRelativeSelection(relSel);
    };

    socket.on('doc:update', handleIncomingCrdtUpdate);
    socket.on('doc:yjs-update', handleIncomingCrdtUpdate);

    socket.on(
      'doc:update-rejected',
      async ({ documentId: eventDocId, code, message, role: nextRole, authoritativeState }) => {
        if (disposed || (eventDocId && eventDocId !== id)) return;
        if (nextRole) {
          roleRef.current = nextRole;
          setRole(nextRole);
          setDocumentData((prev) => (prev ? { ...prev, role: nextRole } : prev));
        }
        if (code === 'FORBIDDEN_READ_ONLY') {
          const authBytes = toUint8Array(authoritativeState);
          if (authBytes) {
            await replaceLocalDocWithAuthoritative(authBytes);
          }
        }
        toast.error(message || 'Your update was rejected by the server.');
      }
    );

    socket.on('doc:title-updated', ({ documentId: eventDocId, title: updatedTitle }) => {
      if (disposed || (eventDocId && eventDocId !== id)) return;
      setTitle(updatedTitle);
      setDocumentData((prev) => (prev ? { ...prev, title: updatedTitle } : prev));
    });

    // Ephemeral awareness events (completely decoupled from durable doc:update)
    socket.on('awareness:update', (payload) => {
      if (disposed || (payload.documentId && payload.documentId !== id)) return;
      setActiveUsers((prev) => {
        const exists = prev.some((u) => u.socketId === payload.socketId);
        if (exists) {
          return prev.map((u) =>
            u.socketId === payload.socketId
              ? {
                  ...u,
                  role: payload.role ?? u.role,
                  cursor: payload.cursor ?? u.cursor,
                  selection: payload.selection ?? u.selection,
                  isTyping: typeof payload.isTyping === 'boolean' ? payload.isTyping : u.isTyping,
                }
              : u
          );
        }
        return [
          ...prev,
          {
            socketId: payload.socketId,
            userId: payload.userId,
            name: payload.name,
            avatarColor: payload.avatarColor,
            role: payload.role || 'viewer',
            cursor: payload.cursor || { line: 1, column: 1, offset: 0 },
            selection: payload.selection || null,
            isTyping: Boolean(payload.isTyping),
          },
        ];
      });
    });

    socket.on('awareness:remove', ({ documentId: eventDocId, socketId: removedSocketId }) => {
      if (disposed || (eventDocId && eventDocId !== id)) return;
      setActiveUsers((prev) => prev.filter((u) => u.socketId !== removedSocketId));
    });

    socket.on(
      'doc:rolled-back',
      ({
        documentId: eventDocId,
        title: restoredTitle,
        content: restoredContent,
        yjsUpdate,
        versionNumber: nextVer,
        docEpoch: nextEpoch,
        restoredFromVersion,
        restoredBy,
      }) => {
        if (disposed || (eventDocId && eventDocId !== id)) return;
        if (!localYDoc || !localYText) return;

        const relSel = captureRelativeSelection();
        const bytes = toUint8Array(yjsUpdate);
        if (bytes) {
          Y.applyUpdate(localYDoc, bytes, 'remote');
        } else if (typeof restoredContent === 'string') {
          applyTextDiffToYText(localYText, restoredContent, 'remote');
        }
        restoreRelativeSelection(relSel);

        if (typeof nextEpoch === 'number') {
          try {
            localStorage.setItem(getEpochStorageKey(id), String(nextEpoch));
          } catch {
            // ignore
          }
        }

        setTitle(restoredTitle);
        setDocumentData((prev) => (prev ? { ...prev, title: restoredTitle } : prev));
        setVersionNumber(nextVer);
        toast.success(`${restoredBy?.name || 'Document Admin'} restored v${restoredFromVersion}`);
      }
    );

    socket.on('doc:permission-updated', ({ documentId: eventDocId, userId, role: nextRole }) => {
      if (disposed || (eventDocId && eventDocId !== id)) return;
      if (userId === user?.id) {
        roleRef.current = nextRole;
        setRole(nextRole);
        setDocumentData((prev) => (prev ? { ...prev, role: nextRole } : prev));
        if (!isAdminRole(nextRole)) {
          setIsRenaming(false);
        }
        if (nextRole === 'viewer') {
          isTypingRef.current = false;
          toast.error('Your access was restricted to Read-Only (Viewer).');
        } else {
          toast.success(`Your access level changed to ${nextRole}.`);
        }
      }
    });

    socket.on('doc:access-revoked', async ({ documentId: eventDocId, userId, reason }) => {
      if (disposed || (eventDocId && eventDocId !== id)) return;
      if (!userId || userId === user?.id) {
        socket.disconnect();
        await detachLocalYDoc();
        try {
          await clearDocument(getIdbName(id));
        } catch {
          // ignore
        }
        const msg = reason || 'Your access to this document was revoked by the document admin.';
        toast.error(msg);
        setAccessRevoked({ revoked: true, reason: msg });
      }
    });

    socket.on('doc:deleted', async ({ documentId: eventDocId } = {}) => {
      if (disposed || (eventDocId && eventDocId !== id)) return;
      socket.disconnect();
      await detachLocalYDoc();
      try {
        await clearDocument(getIdbName(id));
      } catch {
        // ignore
      }
      toast.error('This document was deleted by the admin.');
      navigate('/', { replace: true });
    });

    socket.on('doc:error', ({ message }) => {
      if (disposed) return;
      toast.error(message);
    });

    // Hydrate local Y.Doc from IndexedDB before connecting to server
    (async () => {
      const ydoc = new Y.Doc();
      const yText = attachLocalYDoc(ydoc);

      try {
        const persistence = new IndexeddbPersistence(getIdbName(id), ydoc);
        localPersistence = persistence;
        await withTimeout(persistence.whenSynced, IDB_SYNC_TIMEOUT_MS);
      } catch {
        // IndexedDB may be unavailable in private browsing; continue in-memory
      }
      if (disposed) return;

      const cachedText = yText.toString();
      if (cachedText) {
        contentRef.current = cachedText;
        setContent(cachedText);
      }

      socket.connect();
    })();

    return () => {
      disposed = true;
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
      if (awarenessTimerRef.current) clearTimeout(awarenessTimerRef.current);
      if (socket.connected) {
        socket.emit('doc:leave', { documentId: id });
      }
      socket.disconnect();
      if (socketRef.current === socket) {
        socketRef.current = null;
      }
      hasHydratedRef.current = false;
      detachLocalYDoc();
    };
  }, [id, token, loadError, accessRevoked.revoked, user?.id, navigate]);

  const emitAwareness = useCallback(
    ({
      cursor = latestCursorRef.current,
      selection = latestSelectionRef.current,
      isTyping,
      immediate = false,
    } = {}) => {
      const socket = socketRef.current;
      if (!socket?.connected) return;

      const sendNow = () => {
        lastAwarenessSentRef.current = Date.now();
        socket.emit('awareness:update', {
          documentId: id,
          cursor,
          selection,
          ...(typeof isTyping === 'boolean' ? { isTyping } : {}),
        });
      };

      const elapsed = Date.now() - lastAwarenessSentRef.current;
      if (immediate || elapsed >= AWARENESS_THROTTLE_MS) {
        if (awarenessTimerRef.current) {
          clearTimeout(awarenessTimerRef.current);
          awarenessTimerRef.current = null;
        }
        sendNow();
      } else if (!awarenessTimerRef.current) {
        awarenessTimerRef.current = setTimeout(() => {
          awarenessTimerRef.current = null;
          sendNow();
        }, AWARENESS_THROTTLE_MS - elapsed);
      }
    },
    [id]
  );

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
      if (cursor) {
        latestCursorRef.current = cursor;
      }

      // Apply optimistically at 0ms latency to local Y.Doc (persisted automatically via y-indexeddb)
      if (yTextRef.current) {
        applyTextDiffToYText(yTextRef.current, nextContent, 'local');
      } else {
        setContent(nextContent);
        contentRef.current = nextContent;
      }

      markSaving();

      if (socketRef.current?.connected) {
        if (!isTypingRef.current) {
          isTypingRef.current = true;
          emitAwareness({
            cursor: cursor || latestCursorRef.current,
            isTyping: true,
            immediate: true,
          });
        }
        if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
        typingTimerRef.current = setTimeout(() => {
          isTypingRef.current = false;
          emitAwareness({ isTyping: false, immediate: true });
        }, 1200);
      }
    },
    [canEdit, markSaving, emitAwareness]
  );

  const handleCursorMove = useCallback(
    (cursor, selection = null) => {
      latestCursorRef.current = cursor;
      latestSelectionRef.current = selection;
      emitAwareness({ cursor, selection });
    },
    [emitAwareness]
  );

  const startRename = () => {
    if (!isAdmin) return;
    setRenameDraft(title);
    setIsRenaming(true);
  };

  const cancelRename = () => {
    setIsRenaming(false);
    setRenameDraft('');
  };

  const handleSaveRename = async (e) => {
    e?.preventDefault();
    if (!isAdmin) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      toast.error('Document name cannot be empty.');
      return;
    }
    if (trimmed === title) {
      setIsRenaming(false);
      return;
    }

    setSavingRename(true);
    try {
      const data = await documentsApi.update(id, { title: trimmed });
      const updatedTitle = data.document?.title || trimmed;
      setTitle(updatedTitle);
      setDocumentData((prev) => (prev ? { ...prev, title: updatedTitle } : prev));
      setIsRenaming(false);
      toast.success('Document renamed');
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to rename document'));
    } finally {
      setSavingRename(false);
    }
  };

  const handleDeleteDocument = async () => {
    if (!isAdmin) return;
    if (!window.confirm(`Delete "${title}" permanently? This cannot be undone.`)) {
      return;
    }
    try {
      await documentsApi.remove(id);
      toast.success('Document deleted');
      navigate('/', { replace: true });
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to delete document'));
    }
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

  if (accessRevoked.revoked) {
    return (
      <div className="flex h-screen flex-col items-center justify-center bg-slate-50 p-4 text-center">
        <div className="max-w-md rounded-2xl border border-red-200 bg-white p-8 shadow-sm">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-50 text-red-600">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-lg font-semibold text-slate-900">Access Revoked</h1>
          <p className="mt-2 text-sm text-slate-600">
            {accessRevoked.reason || 'You no longer have permission to view or edit this document.'}
          </p>
          <Link
            to="/"
            className="mt-6 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back to Workspace</span>
          </Link>
        </div>
      </div>
    );
  }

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

  const syncLabel =
    syncStatus === 'synced'
      ? 'Live · CRDT Synced'
      : syncStatus === 'syncing'
      ? 'Syncing...'
      : syncStatus === 'offline'
      ? 'Offline · IndexedDB Cached'
      : 'Connecting...';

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
            {/* Document Title: Clean read-only text; explicit Rename button for Document Admins ONLY */}
            {isAdmin && isRenaming ? (
              <form onSubmit={handleSaveRename} className="flex items-center gap-1.5">
                <input
                  type="text"
                  autoFocus
                  maxLength={160}
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') cancelRename();
                  }}
                  placeholder="Document name"
                  className="min-w-0 flex-1 rounded-lg border border-indigo-400 bg-slate-50 px-2 py-0.5 text-base font-semibold text-slate-900 outline-none ring-2 ring-indigo-100"
                />
                <button
                  type="submit"
                  disabled={savingRename || !renameDraft.trim()}
                  title="Save name"
                  className="rounded-md bg-indigo-600 p-1 text-white transition hover:bg-indigo-700 disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={cancelRename}
                  title="Cancel"
                  className="rounded-md border border-slate-200 p-1 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </form>
            ) : (
              <div className="flex items-center gap-1.5 px-1">
                <h1
                  className="truncate text-base font-semibold text-slate-900 select-text"
                  title={title}
                >
                  {title || 'Untitled Document'}
                </h1>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={startRename}
                    title="Rename document (Admin only)"
                    className="shrink-0 rounded-md p-1 text-slate-400 transition hover:bg-slate-100 hover:text-indigo-600"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}

            <div className="mt-0.5 flex items-center gap-2.5 px-1 text-[11px] text-slate-500">
              <span className="inline-flex items-center gap-1">
                {connected && syncStatus === 'synced' ? (
                  <>
                    <Wifi className="h-3 w-3 text-emerald-500" />
                    <span className="font-medium text-emerald-700">{syncLabel}</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="h-3 w-3 text-amber-500" />
                    <span className="font-medium text-amber-700">{syncLabel}</span>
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

          {isAdmin && (
            <button
              type="button"
              onClick={handleDeleteDocument}
              title="Delete document (Admin only)"
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-medium text-red-600 transition hover:bg-red-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}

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

      {/* Read-Only Banner for Viewers */}
      {!canEdit && (
        <div className="flex items-center justify-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-xs font-medium text-amber-800">
          <Lock className="h-3.5 w-3.5" />
          <span>Read-Only Mode — You have Viewer access to this document.</span>
        </div>
      )}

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
          isAdmin={isAdmin}
          onClose={() => setShowHistoryModal(false)}
          onRolledBack={(data) => {
            if (data?.document) {
              setTitle(data.document.title);
              setVersionNumber(data.document.currentVersionNumber);
              if (!socketRef.current?.connected && yTextRef.current) {
                applyTextDiffToYText(yTextRef.current, data.document.content, 'remote');
              }
            }
          }}
        />
      )}
    </div>
  );
}

import { useMemo, useRef, useState } from 'react';
import { offsetToLineCol } from '../utils/cursorSync';

export default function MarkdownEditor({
  textareaRef,
  content,
  onChange,
  onCursorMove,
  readOnly,
  remoteUsers = [],
  currentSocketId,
}) {
  const gutterRef = useRef(null);
  const [scrollPos, setScrollPos] = useState({ top: 0, left: 0 });
  const [localCursor, setLocalCursor] = useState({ line: 1, column: 1, offset: 0 });

  const lines = useMemo(() => (content || '').split('\n'), [content]);
  const wordCount = useMemo(() => {
    const trimmed = (content || '').trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }, [content]);

  const handleScroll = (e) => {
    const { scrollTop, scrollLeft } = e.target;
    setScrollPos({ top: scrollTop, left: scrollLeft });
    if (gutterRef.current) {
      gutterRef.current.scrollTop = scrollTop;
    }
  };

  const emitCursor = (target) => {
    if (!target) return null;
    const pos = offsetToLineCol(target.value, target.selectionStart);
    const selection =
      target.selectionEnd > target.selectionStart
        ? { start: target.selectionStart, end: target.selectionEnd }
        : null;
    setLocalCursor(pos);
    onCursorMove?.(pos, selection);
    return pos;
  };

  const handleKeyDown = (e) => {
    if (readOnly) return;
    if (e.key === 'Tab') {
      e.preventDefault();
      const el = e.target;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = `${content.slice(0, start)}  ${content.slice(end)}`;
      const nextPos = offsetToLineCol(next, start + 2);
      onChange(next, nextPos);
      requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = start + 2;
        emitCursor(el);
      });
    }
  };

  const activeRemoteCursors = remoteUsers.filter(
    (u) => u.socketId && u.socketId !== currentSocketId && u.cursor
  );

  const typingUsers = remoteUsers.filter(
    (u) => u.socketId && u.socketId !== currentSocketId && u.isTyping
  );

  return (
    <div className="flex h-full flex-col bg-white">
      <div className="relative flex flex-1 overflow-hidden">
        {/* Line Numbers Gutter */}
        <div
          ref={gutterRef}
          aria-hidden="true"
          className="w-12 shrink-0 select-none overflow-hidden border-r border-slate-200 bg-slate-50 py-4 pr-2.5 text-right font-mono text-xs leading-6 text-slate-400"
        >
          {lines.map((_, idx) => (
            <div key={idx} className="h-6">
              {idx + 1}
            </div>
          ))}
        </div>

        {/* Editor Area + Remote Cursor Layer */}
        <div className="relative flex-1 overflow-hidden">
          <textarea
            ref={textareaRef}
            value={content}
            readOnly={readOnly}
            onChange={(e) => {
              const pos = offsetToLineCol(e.target.value, e.target.selectionStart);
              setLocalCursor(pos);
              onChange(e.target.value, pos);
              onCursorMove?.(pos, null);
            }}
            onClick={(e) => emitCursor(e.target)}
            onKeyUp={(e) => emitCursor(e.target)}
            onSelect={(e) => emitCursor(e.target)}
            onKeyDown={handleKeyDown}
            onScroll={handleScroll}
            spellCheck={false}
            placeholder={
              readOnly
                ? 'This document is currently empty.'
                : 'Start writing Markdown... (# Heading, **bold**, ```code```)'
            }
            className="h-full w-full resize-none bg-transparent px-5 py-4 font-mono text-sm leading-6 text-slate-800 outline-none placeholder:text-slate-400"
          />

          {/* Remote Colored Cursors Overlay */}
          <div className="pointer-events-none absolute inset-0 overflow-hidden">
            {activeRemoteCursors.map((u) => {
              const line = Math.max(1, u.cursor?.line || 1);
              const col = Math.max(1, u.cursor?.column || 1);
              const topPx = 16 + (line - 1) * 24 - scrollPos.top;
              const leftCh = col - 1;

              if (topPx < -24 || topPx > 2000) return null;

              const color = u.avatarColor || '#2563EB';
              // Place name pill below caret when near the top edge (line 1) so it is never clipped
              const placeLabelBelow = topPx < 24;

              return (
                <div
                  key={u.socketId}
                  className="absolute z-10 transition-all duration-75"
                  style={{
                    top: `${topPx}px`,
                    left: `calc(1.25rem + ${leftCh}ch - ${scrollPos.left}px)`,
                  }}
                >
                  <div
                    className="relative h-6 w-[2px] rounded-full"
                    style={{ backgroundColor: color }}
                  >
                    <div
                      className="absolute -left-[3px] -top-[3px] h-2 w-2 rounded-full"
                      style={{ backgroundColor: color }}
                    />
                  </div>
                  <div
                    className={`absolute left-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white shadow-sm ${
                      placeLabelBelow ? 'top-6' : '-top-4'
                    }`}
                    style={{ backgroundColor: color }}
                  >
                    {u.name}
                    {u.isTyping ? ' ✎' : ''}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Bottom Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-1.5 text-xs text-slate-500">
        <div className="flex items-center gap-4">
          <span>
            Ln {localCursor.line}, Col {localCursor.column}
          </span>
          <span>{lines.length} lines</span>
          <span>{wordCount} words</span>
          <span>{(content || '').length} chars</span>
        </div>

        <div className="flex items-center gap-2">
          {typingUsers.length > 0 && (
            <span className="inline-flex items-center gap-1.5 font-medium text-indigo-600">
              <span className="flex h-2 w-2 rounded-full bg-indigo-500 animate-ping" />
              {typingUsers.length === 1
                ? `${typingUsers[0].name} is typing...`
                : `${typingUsers.map((u) => u.name).slice(0, 2).join(', ')} are typing...`}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

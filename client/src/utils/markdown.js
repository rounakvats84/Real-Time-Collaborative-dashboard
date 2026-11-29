/**
 * Wraps the current selection in prefix/suffix markers (e.g. **bold**).
 */
export function wrapSelection(text, selStart, selEnd, prefix, suffix = prefix, placeholder = 'text') {
  const selected = text.slice(selStart, selEnd);
  const inner = selected || placeholder;
  const nextText = text.slice(0, selStart) + prefix + inner + suffix + text.slice(selEnd);
  const nextStart = selStart + prefix.length;
  const nextEnd = nextStart + inner.length;
  return { text: nextText, selStart: nextStart, selEnd: nextEnd };
}

/**
 * Prefixes every line touched by the selection (e.g. '# ', '- ', '> ').
 */
export function prefixLines(text, selStart, selEnd, prefix) {
  const lineStart = text.lastIndexOf('\n', Math.max(0, selStart - 1)) + 1;
  const lineEndIdx = text.indexOf('\n', selEnd);
  const lineEnd = lineEndIdx === -1 ? text.length : lineEndIdx;

  const block = text.slice(lineStart, lineEnd);
  const lines = block.split('\n');
  const allPrefixed = lines.every((l) => l.startsWith(prefix));

  const transformed = lines
    .map((l) => (allPrefixed ? l.slice(prefix.length) : `${prefix}${l}`))
    .join('\n');

  const nextText = text.slice(0, lineStart) + transformed + text.slice(lineEnd);
  return {
    text: nextText,
    selStart: lineStart,
    selEnd: lineStart + transformed.length,
  };
}

/**
 * Inserts a block snippet at the cursor or replaces the selection.
 */
export function insertBlock(text, selStart, selEnd, snippet, cursorOffsetFromStart = null) {
  const before = text.slice(0, selStart);
  const after = text.slice(selEnd);
  const needsLeadingNewline = before.length > 0 && !before.endsWith('\n');
  const prefix = needsLeadingNewline ? '\n\n' : '';
  const nextText = before + prefix + snippet + after;
  const base = before.length + prefix.length;
  const pos = cursorOffsetFromStart !== null ? base + cursorOffsetFromStart : base + snippet.length;
  return { text: nextText, selStart: pos, selEnd: pos };
}

function sanitizeFilename(title) {
  return (title || 'document')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\-_\s]+/g, '')
    .replace(/\s+/g, '-') || 'document';
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function exportAsMarkdown(title, content) {
  const filename = `${sanitizeFilename(title)}.md`;
  const blob = new Blob([content || ''], { type: 'text/markdown;charset=utf-8' });
  triggerDownload(blob, filename);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function exportAsHtml(title, renderedInnerHtml) {
  const filename = `${sanitizeFilename(title)}.html`;
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title || 'Untitled Document')}</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      line-height: 1.7;
      color: #0f172a;
      max-width: 820px;
      margin: 2.5rem auto;
      padding: 0 1.5rem;
      background: #ffffff;
    }
    h1, h2, h3, h4 { color: #0f172a; margin-top: 1.6em; margin-bottom: 0.6em; line-height: 1.3; }
    h1 { border-bottom: 1px solid #e2e8f0; padding-bottom: 0.35em; }
    a { color: #4f46e5; text-decoration: none; }
    a:hover { text-decoration: underline; }
    code { background: #f1f5f9; padding: 0.15em 0.35em; border-radius: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9em; }
    pre { background: #f8fafc; border: 1px solid #e2e8f0; padding: 1rem; border-radius: 8px; overflow-x: auto; }
    pre code { background: transparent; padding: 0; }
    blockquote { border-left: 4px solid #cbd5e1; margin: 1rem 0; padding: 0.25rem 1rem; color: #475569; }
    table { border-collapse: collapse; width: 100%; margin: 1.25rem 0; }
    th, td { border: 1px solid #e2e8f0; padding: 0.55rem 0.75rem; text-align: left; }
    th { background: #f8fafc; font-weight: 600; }
    hr { border: none; border-top: 1px solid #e2e8f0; margin: 2rem 0; }
    img { max-width: 100%; border-radius: 6px; }
  </style>
</head>
<body>
${renderedInnerHtml || ''}
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  triggerDownload(blob, filename);
}

export const MARKDOWN_GUIDE_TEMPLATE = `# Welcome to CollabMD

CollabMD is a **real-time collaborative Markdown editor** with live presence, colored cursors, and version history.

## Key Capabilities

- **Real-time synchronization** across multiple collaborators
- **Role-based permissions**: \`Owner\`, \`Editor\`, and \`Viewer\`
- **Live Markdown preview** with GitHub Flavored Markdown (GFM)
- **Version history** with auto-snapshots, named checkpoints, visual diffs, and one-click rollback

## Code Example

\`\`\`javascript
function greetCollaborator(name) {
  return \`Hello, \${name}! Welcome to the shared workspace.\`;
}
\`\`\`

## Task Checklist

- [x] Create a new collaborative document
- [ ] Invite teammates by email or shareable link
- [ ] Save a named checkpoint before major edits

> Tip: Use the toolbar above or switch between **Edit**, **Split**, and **Preview** modes anytime.
`;

import {
  Bold,
  CheckSquare,
  Code,
  FileCode2,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Lock,
  Minus,
  Quote,
  Strikethrough,
  Table,
} from 'lucide-react';

const TOOLBAR_GROUPS = [
  [
    { action: 'bold', icon: Bold, label: 'Bold' },
    { action: 'italic', icon: Italic, label: 'Italic' },
    { action: 'strike', icon: Strikethrough, label: 'Strikethrough' },
  ],
  [
    { action: 'h1', icon: Heading1, label: 'Heading 1' },
    { action: 'h2', icon: Heading2, label: 'Heading 2' },
    { action: 'h3', icon: Heading3, label: 'Heading 3' },
  ],
  [
    { action: 'ul', icon: List, label: 'Bullet List' },
    { action: 'ol', icon: ListOrdered, label: 'Numbered List' },
    { action: 'task', icon: CheckSquare, label: 'Task List' },
  ],
  [
    { action: 'quote', icon: Quote, label: 'Blockquote' },
    { action: 'code', icon: Code, label: 'Inline Code' },
    { action: 'codeblock', icon: FileCode2, label: 'Code Block' },
  ],
  [
    { action: 'link', icon: LinkIcon, label: 'Insert Link' },
    { action: 'table', icon: Table, label: 'Insert Table' },
    { action: 'hr', icon: Minus, label: 'Horizontal Rule' },
  ],
];

export default function MarkdownToolbar({ onAction, readOnly }) {
  if (readOnly) {
    return (
      <div className="flex items-center justify-between border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
        <div className="flex items-center gap-2 font-medium">
          <Lock className="h-3.5 w-3.5" />
          <span>Read-only mode (Viewer). Ask the document owner for Editor access to make changes.</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 bg-slate-50/80 px-3 py-1.5">
      {TOOLBAR_GROUPS.map((group, groupIdx) => (
        <div key={groupIdx} className="flex items-center gap-0.5">
          {group.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.action}
                type="button"
                title={item.label}
                onClick={() => onAction(item.action)}
                className="rounded p-1.5 text-slate-600 transition hover:bg-slate-200/70 hover:text-slate-900"
              >
                <Icon className="h-4 w-4" />
              </button>
            );
          })}
          {groupIdx < TOOLBAR_GROUPS.length - 1 && (
            <div className="mx-1.5 h-4 w-px bg-slate-300" />
          )}
        </div>
      ))}
    </div>
  );
}

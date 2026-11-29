import { useMemo } from 'react';
import { diffLines, diffWordsWithSpace } from 'diff';

function splitLinesPreserve(value) {
  const lines = (value ?? '').split('\n');
  // diffLines appends a trailing newline-derived empty string if value ends with '\n'
  if (value?.endsWith('\n') && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function renderInlineWordDiff(oldLine, newLine, side) {
  const parts = diffWordsWithSpace(oldLine, newLine);
  return parts.map((part, idx) => {
    if (part.added) {
      if (side === 'left') return null;
      return (
        <span key={idx} className="rounded bg-emerald-200/80 px-0.5 text-emerald-950">
          {part.value}
        </span>
      );
    }
    if (part.removed) {
      if (side === 'right') return null;
      return (
        <span key={idx} className="rounded bg-rose-200/80 px-0.5 text-rose-950 line-through">
          {part.value}
        </span>
      );
    }
    return <span key={idx}>{part.value}</span>;
  });
}

export default function DiffViewer({ baseText = '', targetText = '', mode = 'side-by-side' }) {
  const { inlineRows, sideBySideRows, stats } = useMemo(() => {
    const chunks = diffLines(baseText, targetText);
    const inline = [];
    const sbs = [];
    let oldLn = 1;
    let newLn = 1;
    let addedCount = 0;
    let removedCount = 0;

    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      const nextChunk = chunks[i + 1];

      // Pair adjacent removed + added chunks for side-by-side word diffing
      if (chunk.removed && nextChunk && nextChunk.added) {
        const removedLines = splitLinesPreserve(chunk.value);
        const addedLines = splitLinesPreserve(nextChunk.value);
        const maxRows = Math.max(removedLines.length, addedLines.length);

        for (let r = 0; r < removedLines.length; r += 1) {
          removedCount += 1;
          inline.push({
            type: 'removed',
            oldLn: oldLn + r,
            newLn: null,
            text: removedLines[r],
          });
        }
        for (let a = 0; a < addedLines.length; a += 1) {
          addedCount += 1;
          inline.push({
            type: 'added',
            oldLn: null,
            newLn: newLn + a,
            text: addedLines[a],
          });
        }

        for (let k = 0; k < maxRows; k += 1) {
          const leftText = k < removedLines.length ? removedLines[k] : null;
          const rightText = k < addedLines.length ? addedLines[k] : null;
          sbs.push({
            left:
              leftText !== null
                ? { ln: oldLn + k, text: leftText, peer: rightText, type: 'removed' }
                : null,
            right:
              rightText !== null
                ? { ln: newLn + k, text: rightText, peer: leftText, type: 'added' }
                : null,
          });
        }

        oldLn += removedLines.length;
        newLn += addedLines.length;
        i += 1; // consumed nextChunk
        continue;
      }

      const lines = splitLinesPreserve(chunk.value);
      if (chunk.added) {
        for (const line of lines) {
          addedCount += 1;
          inline.push({ type: 'added', oldLn: null, newLn, text: line });
          sbs.push({
            left: null,
            right: { ln: newLn, text: line, peer: null, type: 'added' },
          });
          newLn += 1;
        }
      } else if (chunk.removed) {
        for (const line of lines) {
          removedCount += 1;
          inline.push({ type: 'removed', oldLn, newLn: null, text: line });
          sbs.push({
            left: { ln: oldLn, text: line, peer: null, type: 'removed' },
            right: null,
          });
          oldLn += 1;
        }
      } else {
        for (const line of lines) {
          inline.push({ type: 'context', oldLn, newLn, text: line });
          sbs.push({
            left: { ln: oldLn, text: line, peer: null, type: 'context' },
            right: { ln: newLn, text: line, peer: null, type: 'context' },
          });
          oldLn += 1;
          newLn += 1;
        }
      }
    }

    return {
      inlineRows: inline,
      sideBySideRows: sbs,
      stats: { added: addedCount, removed: removedCount },
    };
  }, [baseText, targetText]);

  if (baseText === targetText) {
    return (
      <div className="flex h-full flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center">
        <p className="text-sm font-medium text-slate-700">No content differences</p>
        <p className="mt-1 text-xs text-slate-500">
          Both selected versions have identical Markdown content.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-slate-200 bg-white">
      {/* Diff Stats Header */}
      <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs">
        <span className="font-medium text-slate-600">
          {mode === 'side-by-side' ? 'Side-by-Side Comparison' : 'Inline Unified Diff'}
        </span>
        <div className="flex items-center gap-3 font-mono font-semibold">
          <span className="rounded bg-emerald-100 px-2 py-0.5 text-emerald-800">
            +{stats.added} added
          </span>
          <span className="rounded bg-rose-100 px-2 py-0.5 text-rose-800">
            -{stats.removed} removed
          </span>
        </div>
      </div>

      {/* Diff Rows */}
      <div className="flex-1 overflow-auto font-mono text-xs leading-5">
        {mode === 'inline' ? (
          <table className="w-full border-collapse">
            <tbody>
              {inlineRows.map((row, idx) => {
                const rowBg =
                  row.type === 'added'
                    ? 'bg-emerald-50/90 text-emerald-950'
                    : row.type === 'removed'
                    ? 'bg-rose-50/90 text-rose-950'
                    : 'bg-white text-slate-700';
                const marker = row.type === 'added' ? '+' : row.type === 'removed' ? '-' : ' ';

                return (
                  <tr key={idx} className={rowBg}>
                    <td className="w-10 select-none border-r border-slate-200/70 px-2 py-0.5 text-right text-slate-400">
                      {row.oldLn ?? ''}
                    </td>
                    <td className="w-10 select-none border-r border-slate-200/70 px-2 py-0.5 text-right text-slate-400">
                      {row.newLn ?? ''}
                    </td>
                    <td className="w-6 select-none px-1.5 py-0.5 text-center font-bold opacity-70">
                      {marker}
                    </td>
                    <td className="whitespace-pre-wrap break-all px-2 py-0.5">{row.text || ' '}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <table className="w-full table-fixed border-collapse">
            <tbody>
              {sideBySideRows.map((row, idx) => {
                const leftBg = !row.left
                  ? 'bg-slate-50/80'
                  : row.left.type === 'removed'
                  ? 'bg-rose-50/90 text-rose-950'
                  : 'bg-white text-slate-700';
                const rightBg = !row.right
                  ? 'bg-slate-50/80'
                  : row.right.type === 'added'
                  ? 'bg-emerald-50/90 text-emerald-950'
                  : 'bg-white text-slate-700';

                return (
                  <tr key={idx} className="border-b border-slate-100/80">
                    {/* Left (Base) */}
                    <td className={`w-10 select-none border-r border-slate-200 px-2 py-0.5 text-right text-slate-400 ${leftBg}`}>
                      {row.left?.ln ?? ''}
                    </td>
                    <td className={`w-1/2 whitespace-pre-wrap break-all border-r border-slate-200 px-3 py-0.5 ${leftBg}`}>
                      {row.left ? (
                        row.left.type === 'removed' && row.left.peer !== null ? (
                          renderInlineWordDiff(row.left.text, row.left.peer, 'left')
                        ) : (
                          row.left.text || ' '
                        )
                      ) : (
                        ''
                      )}
                    </td>

                    {/* Right (Target) */}
                    <td className={`w-10 select-none border-r border-slate-200 px-2 py-0.5 text-right text-slate-400 ${rightBg}`}>
                      {row.right?.ln ?? ''}
                    </td>
                    <td className={`w-1/2 whitespace-pre-wrap break-all px-3 py-0.5 ${rightBg}`}>
                      {row.right ? (
                        row.right.type === 'added' && row.right.peer !== null ? (
                          renderInlineWordDiff(row.right.peer, row.right.text, 'right')
                        ) : (
                          row.right.text || ' '
                        )
                      ) : (
                        ''
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/**
 * Converts a character offset in text into 1-based { line, column, offset }.
 */
export function offsetToLineCol(text, offset) {
  const safeOffset = Math.max(0, Math.min(offset ?? 0, text.length));
  const slice = text.slice(0, safeOffset);
  const lines = slice.split('\n');
  return {
    line: lines.length,
    column: lines[lines.length - 1].length + 1,
    offset: safeOffset,
  };
}

/**
 * Adjusts local cursor selection indices when remote content replaces oldText -> newText
 * so the local user's caret stays anchored relative to surrounding text.
 */
export function adjustSelection(oldText, newText, selStart, selEnd) {
  if (oldText === newText) {
    return { selStart, selEnd };
  }

  let prefixLen = 0;
  const minLen = Math.min(oldText.length, newText.length);
  while (prefixLen < minLen && oldText[prefixLen] === newText[prefixLen]) {
    prefixLen += 1;
  }

  let oldSuffix = oldText.length;
  let newSuffix = newText.length;
  while (
    oldSuffix > prefixLen &&
    newSuffix > prefixLen &&
    oldText[oldSuffix - 1] === newText[newSuffix - 1]
  ) {
    oldSuffix -= 1;
    newSuffix -= 1;
  }

  const delta = newText.length - oldText.length;

  const mapIndex = (idx) => {
    if (idx <= prefixLen) return idx;
    if (idx >= oldSuffix) return Math.max(prefixLen, idx + delta);
    return Math.min(newSuffix, prefixLen + Math.max(0, idx - prefixLen));
  };

  return {
    selStart: Math.max(0, Math.min(newText.length, mapIndex(selStart))),
    selEnd: Math.max(0, Math.min(newText.length, mapIndex(selEnd))),
  };
}

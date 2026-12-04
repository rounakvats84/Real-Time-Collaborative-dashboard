/**
 * Safely converts Socket.io binary payloads (ArrayBuffer, Uint8Array,
 * Buffer-like { type: 'Buffer', data: number[] }, or number[]) into Uint8Array.
 */
export function toUint8Array(data) {
  if (!data) return null;

  if (data instanceof Uint8Array) {
    return data.byteLength > 0 ? data : null;
  }

  if (data instanceof ArrayBuffer) {
    return data.byteLength > 0 ? new Uint8Array(data) : null;
  }

  if (ArrayBuffer.isView(data)) {
    return data.byteLength > 0
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : null;
  }

  if (typeof data === 'object' && data.type === 'Buffer' && Array.isArray(data.data)) {
    return data.data.length > 0 ? new Uint8Array(data.data) : null;
  }

  if (Array.isArray(data)) {
    return data.length > 0 ? new Uint8Array(data) : null;
  }

  return null;
}

/**
 * Yjs empty update is 2 bytes ([0, 0]).
 */
export function isNonEmptyUpdate(update) {
  return update instanceof Uint8Array && update.byteLength > 2;
}

/**
 * Applies a minimal prefix/suffix text diff onto a Y.Text inside a Yjs transaction
 * so local textarea edits produce compact CRDT deltas.
 */
export function applyTextDiffToYText(yText, nextValue, origin = 'local') {
  if (!yText || !yText.doc) return false;
  const current = yText.toString();
  if (current === nextValue) return false;

  let prefixLen = 0;
  const minLen = Math.min(current.length, nextValue.length);
  while (prefixLen < minLen && current[prefixLen] === nextValue[prefixLen]) {
    prefixLen += 1;
  }

  let oldSuffix = current.length;
  let newSuffix = nextValue.length;
  while (
    oldSuffix > prefixLen &&
    newSuffix > prefixLen &&
    current[oldSuffix - 1] === nextValue[newSuffix - 1]
  ) {
    oldSuffix -= 1;
    newSuffix -= 1;
  }

  const deleteCount = oldSuffix - prefixLen;
  const insertText = nextValue.slice(prefixLen, newSuffix);

  yText.doc.transact(() => {
    if (deleteCount > 0) {
      yText.delete(prefixLen, deleteCount);
    }
    if (insertText.length > 0) {
      yText.insert(prefixLen, insertText);
    }
  }, origin);

  return true;
}

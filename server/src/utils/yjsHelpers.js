import * as Y from 'yjs';

/**
 * Safely normalizes Buffer, Uint8Array, ArrayBuffer, ArrayBufferView,
 * BSON Binary, `{ type: 'Buffer', data: [...] }`, or plain number arrays
 * into a Uint8Array. Returns null if input is empty or invalid.
 */
export function toUint8Array(input) {
  if (!input) return null;

  if (input instanceof Uint8Array) {
    return input.byteLength > 0 ? input : null;
  }

  if (input instanceof ArrayBuffer) {
    return input.byteLength > 0 ? new Uint8Array(input) : null;
  }

  if (ArrayBuffer.isView(input)) {
    return input.byteLength > 0
      ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      : null;
  }

  // BSON Binary (Mongoose .lean() may return Binary with .buffer or .value(true))
  if (typeof input === 'object') {
    if (typeof input.value === 'function') {
      const val = input.value(true);
      if (val && val.length > 0) {
        return new Uint8Array(val);
      }
    }
    if (input.buffer && (Buffer.isBuffer(input.buffer) || input.buffer instanceof Uint8Array)) {
      const len = typeof input.position === 'number' ? input.position : input.buffer.length;
      if (len > 0) {
        return new Uint8Array(input.buffer.subarray(0, len));
      }
    }
    if (input.type === 'Buffer' && Array.isArray(input.data)) {
      return input.data.length > 0 ? new Uint8Array(input.data) : null;
    }
  }

  if (Array.isArray(input)) {
    return input.length > 0 ? new Uint8Array(input) : null;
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
 * Encodes an initial Yjs binary state Buffer from plain text content.
 */
export function createInitialCrdtState(content = '') {
  const ydoc = new Y.Doc();
  try {
    if (content) {
      ydoc.getText('content').insert(0, content);
    }
    return Buffer.from(Y.encodeStateAsUpdate(ydoc));
  } finally {
    ydoc.destroy();
  }
}

/**
 * Replaces the content of ydoc.getText('content') with nextContent using a minimal
 * prefix/suffix diff inside a single Yjs transaction and captures the resulting binary update.
 * Returns null if the text is already identical.
 */
export function replaceYTextContent(ydoc, nextContent = '', origin = 'external') {
  const yText = ydoc.getText('content');
  const current = yText.toString();
  if (current === nextContent) {
    return null;
  }

  let prefixLen = 0;
  const minLen = Math.min(current.length, nextContent.length);
  while (prefixLen < minLen && current[prefixLen] === nextContent[prefixLen]) {
    prefixLen += 1;
  }

  let oldSuffix = current.length;
  let newSuffix = nextContent.length;
  while (
    oldSuffix > prefixLen &&
    newSuffix > prefixLen &&
    current[oldSuffix - 1] === nextContent[newSuffix - 1]
  ) {
    oldSuffix -= 1;
    newSuffix -= 1;
  }

  const deleteCount = oldSuffix - prefixLen;
  const insertText = nextContent.slice(prefixLen, newSuffix);

  let capturedUpdate = null;
  const onUpdate = (update, txOrigin) => {
    if (txOrigin === origin) {
      capturedUpdate = update;
    }
  };

  ydoc.on('update', onUpdate);
  try {
    ydoc.transact(() => {
      if (deleteCount > 0) {
        yText.delete(prefixLen, deleteCount);
      }
      if (insertText.length > 0) {
        yText.insert(prefixLen, insertText);
      }
    }, origin);
  } finally {
    ydoc.off('update', onUpdate);
  }

  return capturedUpdate;
}

import assert from 'node:assert/strict';
import http from 'http';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { Server } from 'socket.io';
import { io as createSocketClient } from 'socket.io-client';
import * as Y from 'yjs';

import env, { validateEnv } from '../src/config/env.js';
import { connectDB } from '../src/config/db.js';
import { seedDatabase } from '../src/config/seed.js';
import app from '../src/app.js';
import { registerSocketHandlers } from '../src/sockets/socketHandler.js';
import collaborationStore from '../src/services/collaborationStore.js';
import DocumentUpdate from '../src/models/DocumentUpdate.js';
import User from '../src/models/User.js';
import Document from '../src/models/Document.js';
import DocumentVersion from '../src/models/DocumentVersion.js';
import {
  createInitialCrdtState,
  isNonEmptyUpdate,
  toUint8Array,
} from '../src/utils/yjsHelpers.js';

function waitUntil(predicate, timeoutMs = 5000, intervalMs = 25) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      try {
        if (predicate()) {
          resolve();
          return;
        }
      } catch (err) {
        reject(err);
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for condition`));
        return;
      }
      setTimeout(check, intervalMs);
    };
    check();
  });
}

function createSimulatedCrdtClient({ serverUrl, token, documentId, name }) {
  const ydoc = new Y.Doc();
  const yText = ydoc.getText('content');
  let hasHydrated = false;
  let synced = false;

  const socket = createSocketClient(serverUrl, {
    auth: { token },
    autoConnect: false,
    transports: ['websocket'],
    reconnection: false,
  });

  ydoc.on('update', (update, origin) => {
    if (origin !== 'local') return;
    if (socket.connected && isNonEmptyUpdate(update)) {
      socket.emit('doc:update', { documentId, update });
    }
  });

  socket.on('connect', () => {
    socket.emit('doc:join', {
      documentId,
      stateVector: hasHydrated ? Y.encodeStateVector(ydoc) : undefined,
    });
  });

  socket.on('disconnect', () => {
    synced = false;
  });

  socket.on('doc:joined', (payload) => {
    const incoming = toUint8Array(payload.yjsUpdate);
    if (incoming) {
      Y.applyUpdate(ydoc, incoming, 'remote');
    }
    hasHydrated = true;

    const serverSv = toUint8Array(payload.serverStateVector);
    if (serverSv) {
      const offlineDiff = Y.encodeStateAsUpdate(ydoc, serverSv);
      if (isNonEmptyUpdate(offlineDiff)) {
        socket.emit('doc:update', { documentId, update: offlineDiff });
      }
    }
    synced = true;
  });

  socket.on('doc:update', ({ update, socketId }) => {
    if (socketId && socketId === socket.id) return;
    const bytes = toUint8Array(update);
    if (bytes) {
      Y.applyUpdate(ydoc, bytes, 'remote');
    }
  });

  socket.on('doc:error', ({ message }) => {
    throw new Error(`[${name}] Socket error: ${message}`);
  });

  return {
    name,
    ydoc,
    yText,
    socket,
    isSynced: () => synced,
    connectAndWait: async () => {
      synced = false;
      socket.connect();
      await waitUntil(() => synced);
    },
    disconnect: () => {
      synced = false;
      socket.disconnect();
    },
    transact: (fn) => {
      ydoc.transact(() => fn(yText), 'local');
    },
    destroy: () => {
      socket.disconnect();
      ydoc.destroy();
    },
  };
}

async function runTests() {
  validateEnv();
  await connectDB();
  await seedDatabase();

  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: '*', credentials: true },
  });
  app.set('io', io);
  registerSocketHandlers(io);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const serverUrl = `http://127.0.0.1:${port}`;

  let testDoc = null;
  let clientA = null;
  let clientB = null;

  try {
    const alice = await User.findOne({ email: 'alice@collabmd.dev' }).lean();
    const bob = await User.findOne({ email: 'bob@collabmd.dev' }).lean();
    assert.ok(alice && bob, 'Seeded users alice and bob must exist');

    const sign = (u) =>
      jwt.sign({ sub: u._id.toString(), email: u.email, name: u.name }, env.jwtSecret, {
        expiresIn: '1h',
      });

    const initialContent = 'Hello World\nLine 2\n';
    const initialSnapshot = createInitialCrdtState(initialContent);
    testDoc = await Document.create({
      title: 'CRDT Concurrency Verification Doc',
      content: initialContent,
      crdtState: initialSnapshot,
      latestSnapshot: initialSnapshot,
      docEpoch: 1,
      owner: alice._id,
      collaborators: [{ user: bob._id, role: 'editor' }],
      lastEditedBy: alice._id,
      currentVersionNumber: 1,
    });

    const docId = testDoc._id.toString();

    clientA = createSimulatedCrdtClient({
      serverUrl,
      token: sign(alice),
      documentId: docId,
      name: 'ClientA(Alice)',
    });
    clientB = createSimulatedCrdtClient({
      serverUrl,
      token: sign(bob),
      documentId: docId,
      name: 'ClientB(Bob)',
    });

    await Promise.all([clientA.connectAndWait(), clientB.connectAndWait()]);
    assert.equal(clientA.yText.toString(), initialContent);
    assert.equal(clientB.yText.toString(), initialContent);
    console.log('✓ Initial hydration synced on both clients.');

    // -------------------------------------------------------------------------
    // Test 1: Simultaneous overlapping conflicting edits
    // -------------------------------------------------------------------------
    clientA.transact((yText) => {
      yText.insert(0, '[A] ');
      yText.insert(yText.length, '[A-end]');
    });

    clientB.transact((yText) => {
      yText.insert(0, '[B] ');
      const worldIdx = yText.toString().indexOf('World');
      yText.delete(worldIdx, 5);
      yText.insert(worldIdx, 'CollabMD');
      yText.insert(yText.length, '[B-end]');
    });

    await waitUntil(
      () =>
        clientA.yText.toString() === clientB.yText.toString() &&
        clientA.yText.toString().includes('[A]') &&
        clientA.yText.toString().includes('[B]') &&
        clientA.yText.toString().includes('CollabMD') &&
        clientA.yText.toString().includes('[A-end]') &&
        clientA.yText.toString().includes('[B-end]')
    );

    console.log('✓ Test 1 passed (concurrent overlapping edits converged):', JSON.stringify(clientA.yText.toString()));

    // -------------------------------------------------------------------------
    // Test 2: Offline edit + out-of-order reconnect merge
    // -------------------------------------------------------------------------
    clientB.disconnect();
    await waitUntil(() => !clientB.socket.connected);

    // Client A edits online while Client B edits offline at overlapping/distinct positions
    clientA.transact((yText) => {
      yText.insert(0, 'Title: ');
      yText.insert(yText.length, '\n[Online-A]');
    });

    clientB.transact((yText) => {
      const line2Idx = yText.toString().indexOf('Line 2');
      yText.insert(line2Idx + 'Line 2'.length, ' (v2)');
      yText.insert(yText.length, '\n[Offline-B]');
    });

    // Ensure Client B reconnects and exchanges state vectors + offline deltas
    await clientB.connectAndWait();

    await waitUntil(
      () =>
        clientA.yText.toString() === clientB.yText.toString() &&
        clientA.yText.toString().includes('Title: ') &&
        clientA.yText.toString().includes('[Online-A]') &&
        clientA.yText.toString().includes('Line 2 (v2)') &&
        clientA.yText.toString().includes('[Offline-B]')
    );

    const expectedFinalText = clientA.yText.toString();
    assert.equal(clientB.yText.toString(), expectedFinalText);
    console.log('✓ Test 2 passed (offline edit & reconnect merge converged).');

    // -------------------------------------------------------------------------
    // Test 3: MongoDB binary crdtState persistence & fresh Y.Doc rehydration
    // -------------------------------------------------------------------------
    clientA.disconnect();
    clientB.disconnect();

    let persisted = null;
    await waitUntil(async () => {
      // Wait for collaborationStore.leaveRoom flush to finish persisting to Atlas
      return true;
    });

    // Poll MongoDB briefly until room disconnect flush + compaction finishes
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      persisted = await Document.findById(docId).select('+latestSnapshot +crdtState').lean();
      if (
        persisted?.content === expectedFinalText &&
        (toUint8Array(persisted.latestSnapshot) || toUint8Array(persisted.crdtState))
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    assert.ok(persisted, 'Persisted document must exist in MongoDB');
    assert.equal(persisted.content, expectedFinalText, 'MongoDB plain content must match converged CRDT text');

    const persistedBytes = toUint8Array(persisted.latestSnapshot) || toUint8Array(persisted.crdtState);
    assert.ok(persistedBytes && persistedBytes.byteLength > 2, 'MongoDB latestSnapshot binary buffer must be saved');

    const rehydratedDoc = new Y.Doc();
    Y.applyUpdate(rehydratedDoc, persistedBytes);
    assert.equal(
      rehydratedDoc.getText('content').toString(),
      expectedFinalText,
      'Rehydrated Y.Doc from MongoDB crdtState must match converged text'
    );
    rehydratedDoc.destroy();

    console.log('✓ Test 3 passed (MongoDB binary crdtState persisted & rehydrated identically).');
    console.log('\nALL CRDT CONCURRENCY & PERSISTENCE TESTS PASSED!');
  } finally {
    clientA?.destroy();
    clientB?.destroy();

    await collaborationStore.flushAll();

    if (testDoc?._id) {
      await DocumentUpdate.deleteMany({ documentId: testDoc._id });
      await DocumentVersion.deleteMany({ document: testDoc._id });
      await Document.deleteOne({ _id: testDoc._id });
    }

    io.close();
    await new Promise((resolve) => server.close(resolve));
    await mongoose.connection.close();
  }
}

runTests().catch((err) => {
  console.error('CRDT concurrency test failed:', err);
  process.exit(1);
});

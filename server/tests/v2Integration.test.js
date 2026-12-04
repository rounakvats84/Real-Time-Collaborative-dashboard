import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'http';
import mongoose from 'mongoose';
import { Server } from 'socket.io';
import { io as createSocketClient } from 'socket.io-client';
import * as Y from 'yjs';

import env, { validateEnv } from '../src/config/env.js';
import { connectDB } from '../src/config/db.js';
import { createApp } from '../src/app.js';
import { registerSocketHandlers } from '../src/sockets/socketHandler.js';
import { CollaborationStore } from '../src/services/collaborationStore.js';
import { RedisBus } from '../src/services/redisBus.js';
import { MetricsService } from '../src/services/metricsService.js';
import User from '../src/models/User.js';
import Document from '../src/models/Document.js';
import DocumentUpdate from '../src/models/DocumentUpdate.js';
import DocumentVersion from '../src/models/DocumentVersion.js';
import { isNonEmptyUpdate, toUint8Array } from '../src/utils/yjsHelpers.js';

function waitUntil(predicate, timeoutMs = 8000, intervalMs = 25) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      try {
        if (predicate()) return resolve();
      } catch (err) {
        return reject(err);
      }
      if (Date.now() - start >= timeoutMs) {
        return reject(new Error(`Timed out after ${timeoutMs}ms waiting for condition`));
      }
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}

async function apiFetch(baseUrl, path, { method = 'GET', token = null, body = null } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function createNodeInstance(instanceId, { compactionThreshold = 8, updateFlushMs = 200 } = {}) {
  const bus = new RedisBus({
    redisUrl: env.redisUrl,
    disabled: false,
    instanceId,
  });
  const metrics = new MetricsService({ instanceId });
  const store = new CollaborationStore({
    bus,
    metrics,
    compactionThreshold,
    updateFlushMs,
  });
  const app = createApp({ store, bus, metrics });
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: '*', credentials: true },
    maxHttpBufferSize: 5 * 1024 * 1024,
  });
  app.set('io', io);

  const { handleControlEvent } = registerSocketHandlers(io, { store, bus, metrics });
  const redisOk = await bus.connect(io, {
    onCrdtUpdate: ({ docId, update, userId }) =>
      store.applyRemoteInstanceUpdate(docId, update, userId),
    onControl: handleControlEvent,
  });
  assert.equal(redisOk, true, `Instance ${instanceId} MUST connect to Docker Redis at ${env.redisUrl}`);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  return {
    instanceId,
    url: `http://127.0.0.1:${port}`,
    io,
    store,
    bus,
    metrics,
    close: async () => {
      await store.flushAll();
      await new Promise((resolve) => io.close(() => resolve()));
      await new Promise((resolve) => server.close(() => resolve()));
      await bus.close();
    },
  };
}

function createPeerClient({ serverUrl, token, documentId, name }) {
  const ydoc = new Y.Doc();
  const yText = ydoc.getText('content');
  let synced = false;
  let role = null;
  let lastPermissionEvent = null;
  let lastRejectedEvent = null;
  let lastRevokedEvent = null;
  let lastRollbackEvent = null;
  const awarenessReceived = [];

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
      stateVector: synced ? Y.encodeStateVector(ydoc) : undefined,
    });
  });

  socket.on('disconnect', () => {
    synced = false;
  });

  socket.on('doc:joined', (payload) => {
    role = payload.role;
    const incoming = toUint8Array(payload.yjsUpdate);
    if (incoming) {
      Y.applyUpdate(ydoc, incoming, 'remote');
    }
    const serverSv = toUint8Array(payload.serverStateVector);
    if (serverSv && (role === 'admin' || role === 'editor')) {
      const diff = Y.encodeStateAsUpdate(ydoc, serverSv);
      if (isNonEmptyUpdate(diff)) {
        socket.emit('doc:update', { documentId, update: diff });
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

  socket.on('doc:permission-updated', (evt) => {
    role = evt.role;
    lastPermissionEvent = evt;
  });

  socket.on('doc:update-rejected', (evt) => {
    lastRejectedEvent = evt;
  });

  socket.on('doc:access-revoked', (evt) => {
    lastRevokedEvent = evt;
  });

  socket.on('doc:rolled-back', (evt) => {
    const bytes = toUint8Array(evt.yjsUpdate);
    if (bytes) {
      Y.applyUpdate(ydoc, bytes, 'remote');
    }
    lastRollbackEvent = evt;
  });

  socket.on('awareness:update', (evt) => {
    awarenessReceived.push(evt);
  });

  return {
    name,
    ydoc,
    yText,
    socket,
    getRole: () => role,
    getLastPermissionEvent: () => lastPermissionEvent,
    getLastRejectedEvent: () => lastRejectedEvent,
    getLastRevokedEvent: () => lastRevokedEvent,
    getLastRollbackEvent: () => lastRollbackEvent,
    getAwarenessReceived: () => awarenessReceived,
    resetEvents: () => {
      lastPermissionEvent = null;
      lastRejectedEvent = null;
      lastRevokedEvent = null;
      lastRollbackEvent = null;
    },
    connectAndWait: async ({ sendStateVector = false } = {}) => {
      synced = false;
      if (sendStateVector) {
        socket.off('connect');
        socket.on('connect', () => {
          socket.emit('doc:join', {
            documentId,
            stateVector: Y.encodeStateVector(ydoc),
          });
        });
      }
      socket.connect();
      await waitUntil(() => synced || lastRevokedEvent !== null);
    },
    disconnect: () => {
      synced = false;
      socket.disconnect();
    },
    edit: (fn) => ydoc.transact(() => fn(yText), 'local'),
    destroy: () => {
      socket.disconnect();
      ydoc.destroy();
    },
  };
}

async function runV2Tests() {
  validateEnv();
  await connectDB();

  const nodeA = await createNodeInstance('test-node-A');
  const nodeB = await createNodeInstance('test-node-B');

  const suffix = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const createdUserIds = [];
  const createdDocIds = [];
  let peerA = null;
  let peerB = null;

  try {
    // -----------------------------------------------------------------------
    // 1. Health & Metrics endpoints + Redis Adapter status
    // -----------------------------------------------------------------------
    const healthA = await apiFetch(nodeA.url, '/health');
    assert.equal(healthA.status, 200);
    assert.equal(healthA.data.redis.connected, true);
    assert.equal(healthA.data.redis.adapterReady, true);
    console.log('✓ 1. /health and Redis Adapter verified across instances.');

    // -----------------------------------------------------------------------
    // 2. Document-Scoped RBAC: Any newly registered user creates docs as admin
    // -----------------------------------------------------------------------
    const regA = await apiFetch(nodeA.url, '/api/auth/register', {
      method: 'POST',
      body: { name: 'User A', email: `usera-${suffix}@collabmd.dev`, password: 'password123' },
    });
    const regB = await apiFetch(nodeB.url, '/api/auth/register', {
      method: 'POST',
      body: { name: 'User B', email: `userb-${suffix}@collabmd.dev`, password: 'password123' },
    });
    assert.equal(regA.status, 201);
    assert.equal(regB.status, 201);
    createdUserIds.push(regA.data.user.id, regB.data.user.id);

    const tokenA = regA.data.token;
    const tokenB = regB.data.token;
    const userBId = regB.data.user.id;

    const doc1Res = await apiFetch(nodeA.url, '/api/documents', {
      method: 'POST',
      token: tokenA,
      body: { title: 'Doc 1 (User A Admin)', content: 'Initial line\n' },
    });
    assert.equal(doc1Res.status, 201);
    assert.equal(doc1Res.data.document.role, 'admin');
    const doc1Id = doc1Res.data.document.id;
    createdDocIds.push(doc1Id);

    // User A invites User B as editor on Doc 1
    const shareRes = await apiFetch(nodeA.url, `/api/documents/${doc1Id}/share`, {
      method: 'POST',
      token: tokenA,
      body: { email: `userb-${suffix}@collabmd.dev`, role: 'editor' },
    });
    assert.equal(shareRes.status, 200);

    // User B independently creates Doc 2 and becomes admin of Doc 2
    const doc2Res = await apiFetch(nodeB.url, '/api/documents', {
      method: 'POST',
      token: tokenB,
      body: { title: 'Doc 2 (User B Admin)', content: 'Owned by B' },
    });
    assert.equal(doc2Res.status, 201);
    assert.equal(doc2Res.data.document.role, 'admin');
    createdDocIds.push(doc2Res.data.document.id);
    console.log('✓ 2. Document-scoped RBAC: User A admin of Doc 1, User B editor of Doc 1 & admin of Doc 2.');

    // -----------------------------------------------------------------------
    // 3. Cross-Instance Bidirectional Yjs Sync (User A on Node A, User B on Node B)
    // -----------------------------------------------------------------------
    peerA = createPeerClient({ serverUrl: nodeA.url, token: tokenA, documentId: doc1Id, name: 'PeerA' });
    peerB = createPeerClient({ serverUrl: nodeB.url, token: tokenB, documentId: doc1Id, name: 'PeerB' });

    await Promise.all([peerA.connectAndWait(), peerB.connectAndWait()]);
    assert.equal(peerA.getRole(), 'admin');
    assert.equal(peerB.getRole(), 'editor');
    assert.equal(peerA.yText.toString(), 'Initial line\n');
    assert.equal(peerB.yText.toString(), 'Initial line\n');

    peerA.edit((t) => t.insert(0, '[Admin-NodeA] '));
    peerB.edit((t) => t.insert(t.length, '[Editor-NodeB]\n'));

    await waitUntil(
      () =>
        peerA.yText.toString() === peerB.yText.toString() &&
        peerA.yText.toString().includes('[Admin-NodeA]') &&
        peerA.yText.toString().includes('[Editor-NodeB]')
    );
    console.log('✓ 3. Cross-instance bidirectional Yjs binary sync converged across Node A & Node B.');

    // -----------------------------------------------------------------------
    // 4. Incremental document_updates log + Auto-Compaction into latestSnapshot
    // -----------------------------------------------------------------------
    for (let i = 0; i < 10; i += 1) {
      peerB.edit((t) => t.insert(t.length, `edit-${i} `));
    }
    await waitUntil(() => peerA.yText.toString() === peerB.yText.toString());

    await waitUntil(
      () => nodeB.metrics.totalCompactions >= 1 || nodeA.metrics.totalCompactions >= 1,
      5000
    );

    const compactedDoc = await Document.findById(doc1Id).select('+latestSnapshot').lean();
    const compactedBytes = toUint8Array(compactedDoc.latestSnapshot);
    assert.ok(compactedBytes && compactedBytes.byteLength > 2, 'Compacted latestSnapshot must exist');
    const verifyDoc = new Y.Doc();
    Y.applyUpdate(verifyDoc, compactedBytes);
    assert.equal(verifyDoc.getText('content').toString(), peerA.yText.toString());
    verifyDoc.destroy();
    console.log('✓ 4. Incremental binary update log flushed & compacted into MongoDB latestSnapshot.');

    // -----------------------------------------------------------------------
    // 5. Awareness Decoupling & Throttling (never written to MongoDB)
    // -----------------------------------------------------------------------
    const updatesBeforeAwareness = await DocumentUpdate.countDocuments({ documentId: doc1Id });
    for (let i = 0; i < 10; i += 1) {
      peerA.socket.emit('awareness:update', {
        documentId: doc1Id,
        cursor: { line: 1, column: i + 1, offset: i },
        selection: null,
        isTyping: true,
      });
    }
    await waitUntil(() => peerB.getAwarenessReceived().length >= 1);
    // Throttled: 10 immediate emissions should produce far fewer than 10 broadcasts
    assert.ok(
      peerB.getAwarenessReceived().length < 10,
      `Expected throttled awareness (<10), got ${peerB.getAwarenessReceived().length}`
    );
    const updatesAfterAwareness = await DocumentUpdate.countDocuments({ documentId: doc1Id });
    assert.equal(updatesAfterAwareness, updatesBeforeAwareness, 'Awareness must never write to MongoDB');
    console.log('✓ 5. Ephemeral awareness decoupled, throttled, and never persisted to MongoDB.');

    // -----------------------------------------------------------------------
    // 6. Admin-Only Delete & Rollback + Cross-Instance CRDT-Safe Rollback
    // -----------------------------------------------------------------------
    const versionsRes = await apiFetch(nodeA.url, `/api/documents/${doc1Id}/versions`, {
      token: tokenA,
    });
    assert.equal(versionsRes.status, 200);
    const v1 = versionsRes.data.versions.find((v) => v.versionNumber === 1);
    assert.ok(v1, 'Version 1 must exist');

    // Editor cannot rename, delete, or rollback
    const editorRename = await apiFetch(nodeB.url, `/api/documents/${doc1Id}`, {
      method: 'PATCH',
      token: tokenB,
      body: { title: 'Hacked Title By Editor' },
    });
    assert.equal(editorRename.status, 403, 'Editor must be forbidden from renaming document');

    const adminRename = await apiFetch(nodeA.url, `/api/documents/${doc1Id}`, {
      method: 'PATCH',
      token: tokenA,
      body: { title: 'Renamed By Admin' },
    });
    assert.equal(adminRename.status, 200, 'Admin must be able to rename document');
    assert.equal(adminRename.data.document.title, 'Renamed By Admin');

    const editorDel = await apiFetch(nodeB.url, `/api/documents/${doc1Id}`, {
      method: 'DELETE',
      token: tokenB,
    });
    assert.equal(editorDel.status, 403, 'Editor must be forbidden from deleting document');

    const editorRollback = await apiFetch(
      nodeB.url,
      `/api/documents/${doc1Id}/versions/${v1.id}/rollback`,
      { method: 'POST', token: tokenB }
    );
    assert.equal(editorRollback.status, 403, 'Editor must be forbidden from rolling back version');

    // Admin triggers rollback on Node A -> both PeerA (Node A) and PeerB (Node B) converge cleanly
    const adminRollback = await apiFetch(
      nodeA.url,
      `/api/documents/${doc1Id}/versions/${v1.id}/rollback`,
      { method: 'POST', token: tokenA }
    );
    assert.equal(adminRollback.status, 200);

    await waitUntil(
      () =>
        peerA.yText.toString() === 'Initial line\n' &&
        peerB.yText.toString() === 'Initial line\n' &&
        peerB.getLastRollbackEvent() !== null
    );
    console.log('✓ 6. Admin-only rollback & delete enforced; CRDT-safe rollback converged across instances.');

    // -----------------------------------------------------------------------
    // 7. Real-Time Restrict (Downgrade Editor -> Viewer) + Server-Side Drop
    // -----------------------------------------------------------------------
    const restrictRes = await apiFetch(nodeA.url, `/api/documents/${doc1Id}/collaborators/${userBId}`, {
      method: 'PATCH',
      token: tokenA,
      body: { role: 'viewer' },
    });
    assert.equal(restrictRes.status, 200);

    await waitUntil(() => peerB.getLastPermissionEvent()?.role === 'viewer');

    // Forged doc:update from downgraded Viewer on Node B MUST be dropped server-side
    const forgedDoc = new Y.Doc();
    forgedDoc.getText('content').insert(0, 'FORGED_HACK ');
    const forgedUpdate = Y.encodeStateAsUpdate(forgedDoc);
    forgedDoc.destroy();

    peerB.socket.emit('doc:update', { documentId: doc1Id, update: forgedUpdate });

    await waitUntil(() => peerB.getLastRejectedEvent()?.code === 'FORBIDDEN_READ_ONLY');
    assert.equal(peerA.yText.toString(), 'Initial line\n', 'Forged viewer update must NOT reach admin');
    console.log('✓ 7. Real-time Restrict propagated across instances & forged viewer update dropped server-side.');

    // -----------------------------------------------------------------------
    // 8. Offline Reconnect RBAC Guard (downgraded while offline)
    // -----------------------------------------------------------------------
    // Promote back to editor, disconnect, edit offline, downgrade to viewer while offline, reconnect
    await apiFetch(nodeA.url, `/api/documents/${doc1Id}/collaborators/${userBId}`, {
      method: 'PATCH',
      token: tokenA,
      body: { role: 'editor' },
    });
    await waitUntil(() => peerB.getRole() === 'editor');

    peerB.disconnect();
    await waitUntil(() => !peerB.socket.connected);

    // Offline local edit
    peerB.edit((t) => t.insert(0, '[OFFLINE_UNACCEPTED] '));

    // Downgrade to viewer while PeerB is offline
    await apiFetch(nodeA.url, `/api/documents/${doc1Id}/collaborators/${userBId}`, {
      method: 'PATCH',
      token: tokenA,
      body: { role: 'viewer' },
    });

    peerB.resetEvents();
    await peerB.connectAndWait({ sendStateVector: true });
    assert.equal(peerB.getRole(), 'viewer');
    assert.equal(peerA.yText.toString(), 'Initial line\n', 'Offline edits from downgraded viewer must not reach server');
    console.log('✓ 8. Offline reconnect RBAC guard prevented downgraded viewer edits from polluting server.');

    // -----------------------------------------------------------------------
    // 9. Real-Time Kick across Instances + Rejoin & REST Blocked
    // -----------------------------------------------------------------------
    peerB.resetEvents();
    const kickRes = await apiFetch(nodeA.url, `/api/documents/${doc1Id}/collaborators/${userBId}`, {
      method: 'DELETE',
      token: tokenA,
    });
    assert.equal(kickRes.status, 200);

    await waitUntil(() => peerB.getLastRevokedEvent() !== null);

    // Admin edits after kick — PeerB MUST NOT receive it
    peerA.edit((t) => t.insert(t.length, 'SECRET_AFTER_KICK'));
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(peerB.yText.toString().includes('SECRET_AFTER_KICK'), false);

    // Kicked user blocked from REST GET (403)
    const kickedGet = await apiFetch(nodeB.url, `/api/documents/${doc1Id}`, { token: tokenB });
    assert.equal(kickedGet.status, 403);

    // Kicked user blocked from rejoining socket room
    peerB.resetEvents();
    peerB.socket.emit('doc:join', { documentId: doc1Id });
    await waitUntil(() => peerB.getLastRevokedEvent() !== null);
    console.log('✓ 9. Real-time Kick ejected user across instances and blocked rejoin & REST.');

    console.log('\nALL V2 DISTRIBUTED RBAC, REDIS ADAPTER, PERSISTENCE & ROLLBACK TESTS PASSED!');
  } finally {
    peerA?.destroy();
    peerB?.destroy();

    await nodeA.close();
    await nodeB.close();

    if (createdDocIds.length > 0) {
      await DocumentUpdate.deleteMany({ documentId: { $in: createdDocIds } });
      await DocumentVersion.deleteMany({ document: { $in: createdDocIds } });
      await Document.deleteMany({ _id: { $in: createdDocIds } });
    }
    if (createdUserIds.length > 0) {
      await User.deleteMany({ _id: { $in: createdUserIds } });
    }

    await mongoose.connection.close();
  }
}

runV2Tests().catch((err) => {
  console.error('V2 Integration test failed:', err);
  process.exit(1);
});

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'http';
import { io as createSocketClient } from 'socket.io-client';
import * as Y from '../server/node_modules/yjs/dist/yjs.mjs';

const ARGS = new Set(process.argv.slice(2));
const SPAWN_EMBEDDED = ARGS.has('--spawn');
const NUM_CLIENTS = Math.max(2, Number(process.env.CLIENTS) || 60);
const EDITS_PER_CLIENT = Math.max(1, Number(process.env.EDITS_PER_CLIENT) || 4);
const CONVERGENCE_TIMEOUT_MS = Number(process.env.CONVERGENCE_TIMEOUT_MS) || 25000;

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[Math.max(0, idx)].toFixed(2));
}

function toUint8Array(data) {
  if (!data) return null;
  if (data instanceof Uint8Array) return data.byteLength > 0 ? data : null;
  if (data instanceof ArrayBuffer) return data.byteLength > 0 ? new Uint8Array(data) : null;
  if (ArrayBuffer.isView(data)) {
    return data.byteLength > 0
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : null;
  }
  if (typeof data === 'object' && data.type === 'Buffer' && Array.isArray(data.data)) {
    return data.data.length > 0 ? new Uint8Array(data.data) : null;
  }
  return null;
}

function waitUntil(predicate, timeoutMs = 15000, intervalMs = 40) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      try {
        if (predicate()) return resolve();
      } catch (err) {
        return reject(err);
      }
      if (Date.now() - start >= timeoutMs) {
        return reject(new Error(`Timed out after ${timeoutMs}ms`));
      }
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${url}: ${body?.error?.message || JSON.stringify(body)}`);
  }
  return body;
}

async function startEmbeddedServer() {
  const { default: env, validateEnv } = await import('../server/src/config/env.js');
  const { connectDB } = await import('../server/src/config/db.js');
  const { createApp } = await import('../server/src/app.js');
  const { Server } = await import('../server/node_modules/socket.io/dist/index.js');
  const { registerSocketHandlers } = await import('../server/src/sockets/socketHandler.js');
  const { CollaborationStore } = await import('../server/src/services/collaborationStore.js');
  const { RedisBus } = await import('../server/src/services/redisBus.js');
  const { MetricsService } = await import('../server/src/services/metricsService.js');
  const { default: mongoose } = await import('../server/node_modules/mongoose/index.js');

  validateEnv();
  await connectDB();

  const bus = new RedisBus({
    redisUrl: env.redisUrl,
    disabled: env.redisDisabled,
    instanceId: 'load-test-node-1',
  });
  const metrics = new MetricsService({ instanceId: 'load-test-node-1' });
  const store = new CollaborationStore({ bus, metrics });
  const app = createApp({ store, bus, metrics });

  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: '*', credentials: true },
    maxHttpBufferSize: 5 * 1024 * 1024,
  });
  app.set('io', io);

  const { handleControlEvent } = registerSocketHandlers(io, { store, bus, metrics });
  await bus.connect(io, {
    onCrdtUpdate: ({ docId, update, userId }) =>
      store.applyRemoteInstanceUpdate(docId, update, userId),
    onControl: handleControlEvent,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  return {
    serverUrl: `http://127.0.0.1:${port}`,
    cleanupServer: async (tempEmail) => {
      if (tempEmail) {
        const { default: User } = await import('../server/src/models/User.js');
        await User.deleteOne({ email: tempEmail }).catch(() => {});
      }
      await store.flushAll();
      await new Promise((resolve) => io.close(() => resolve()));
      await new Promise((resolve) => server.close(() => resolve()));
      await bus.close();
      await mongoose.connection.close();
    },
  };
}

async function runLoadTest() {
  let serverUrl = process.env.SERVER_URL || 'http://127.0.0.1:5000';
  let cleanupServer = null;

  if (SPAWN_EMBEDDED) {
    const embedded = await startEmbeddedServer();
    serverUrl = embedded.serverUrl;
    cleanupServer = embedded.cleanupServer;
  }

  let token = null;
  let docId = null;
  let tempEmail = null;
  const clients = [];

  try {
    const health = await fetchJson(`${serverUrl}/health`);
    const metricsBefore = await fetchJson(`${serverUrl}/metrics`);

    // Register a fresh temporary admin user for this load test
    const uniqueSuffix = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    tempEmail = `loadtest-${uniqueSuffix}@collabmd.dev`;
    const reg = await fetchJson(`${serverUrl}/api/auth/register`, {
      method: 'POST',
      body: JSON.stringify({
        name: `LoadTester ${uniqueSuffix}`,
        email: tempEmail,
        password: 'password123',
      }),
    });
    token = reg.token;

    // Create a fresh temporary document
    const created = await fetchJson(`${serverUrl}/api/documents`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        title: `Load Test Doc (${NUM_CLIENTS} clients)`,
        content: '# Load Test Header\n',
      }),
    });
    docId = created.document.id;

    // Track end-to-end propagation latencies (ms) from sender emit to peer receipt
    const latenciesMs = [];
    const expectedTokens = [];
    let totalSentUpdates = 0;

    // Spawn NUM_CLIENTS concurrent Socket.io + Yjs clients
    for (let i = 0; i < NUM_CLIENTS; i += 1) {
      const ydoc = new Y.Doc();
      const yText = ydoc.getText('content');
      let joined = false;

      const socket = createSocketClient(serverUrl, {
        auth: { token },
        transports: ['websocket'],
        reconnection: false,
      });

      ydoc.on('update', (update, origin) => {
        if (origin !== 'local') return;
        totalSentUpdates += 1;
        socket.emit('doc:update', { documentId: docId, update });
      });

      socket.on('connect', () => {
        socket.emit('doc:join', { documentId: docId });
      });

      socket.on('doc:joined', (payload) => {
        const bytes = toUint8Array(payload.yjsUpdate);
        if (bytes) {
          Y.applyUpdate(ydoc, bytes, 'remote');
        }
        joined = true;
      });

      socket.on('doc:update', ({ update, socketId, updatedAt }) => {
        if (socketId && socketId === socket.id) return;
        const bytes = toUint8Array(update);
        if (bytes) {
          Y.applyUpdate(ydoc, bytes, 'remote');
        }
        if (typeof updatedAt === 'number') {
          const lag = Math.max(0, Date.now() - updatedAt);
          latenciesMs.push(lag);
        }
      });

      clients.push({
        index: i,
        ydoc,
        yText,
        socket,
        isJoined: () => joined,
      });
    }

    await waitUntil(() => clients.every((c) => c.isJoined()), 20000);
    console.log(`[LoadTest] All ${NUM_CLIENTS} clients connected & hydrated in room doc:${docId}`);

    const editStartMs = Date.now();

    // Concurrent randomized edits + ephemeral awareness bursts across all clients
    await Promise.all(
      clients.map(async (client) => {
        for (let step = 0; step < EDITS_PER_CLIENT; step += 1) {
          await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 45)));

          const marker = `[C${client.index}-E${step}]`;
          expectedTokens.push(marker);

          client.ydoc.transact(() => {
            const len = client.yText.length;
            // Insert concurrently at start or end of document (heavy contention without splitting tokens)
            const pos = Math.random() < 0.5 ? 0 : len;
            client.yText.insert(pos, marker);
          }, 'local');

          // Emit ephemeral awareness cursor/typing update concurrently
          client.socket.emit('awareness:update', {
            documentId: docId,
            cursor: { line: step + 1, column: (client.index % 40) + 1, offset: step * 10 },
            selection: null,
            isTyping: step < EDITS_PER_CLIENT - 1,
          });
        }
      })
    );

    const editDurationSec = Math.max(0.001, (Date.now() - editStartMs) / 1000);

    // Wait for 100% CRDT convergence across all clients
    const expectedTotalLength =
      '# Load Test Header\n'.length +
      expectedTokens.reduce((sum, tok) => sum + tok.length, 0);

    await waitUntil(() => {
      const ref = clients[0].yText.toString();
      if (ref.length !== expectedTotalLength) return false;
      return clients.every((c) => c.yText.toString() === ref);
    }, CONVERGENCE_TIMEOUT_MS);

    const finalText = clients[0].yText.toString();
    const converged = clients.every((c) => c.yText.toString() === finalText);
    const allTokensPresent = expectedTokens.every((t) => finalText.includes(t));

    assert.equal(converged, true, 'All simulated clients must converge to identical CRDT text');
    assert.equal(allTokensPresent, true, 'Every single concurrent edit token must be present');

    const metricsAfter = await fetchJson(`${serverUrl}/metrics`);

    latenciesMs.sort((a, b) => a - b);
    const report = {
      status: 'PASS',
      clients: NUM_CLIENTS,
      editsPerClient: EDITS_PER_CLIENT,
      totalUpdatesSent: totalSentUpdates,
      totalDeliveriesMeasured: latenciesMs.length,
      throughputUpdatesPerSec: Number((totalSentUpdates / editDurationSec).toFixed(2)),
      latencyMs: {
        p50: percentile(latenciesMs, 50),
        p95: percentile(latenciesMs, 95),
        p99: percentile(latenciesMs, 99),
        max: latenciesMs.length ? latenciesMs[latenciesMs.length - 1] : 0,
      },
      convergence: {
        identicalAcrossAllClients: converged,
        allEditsPreserved: allTokensPresent,
        finalDocumentChars: finalText.length,
        finalSha256: crypto.createHash('sha256').update(finalText).digest('hex').slice(0, 16),
      },
      serverMemoryMB: {
        rssBefore: metricsBefore.memory.rssMB,
        rssAfter: metricsAfter.memory.rssMB,
        rssDeltaMB: Number((metricsAfter.memory.rssMB - metricsBefore.memory.rssMB).toFixed(2)),
        heapUsedBefore: metricsBefore.memory.heapUsedMB,
        heapUsedAfter: metricsAfter.memory.heapUsedMB,
        heapDeltaMB: Number(
          (metricsAfter.memory.heapUsedMB - metricsBefore.memory.heapUsedMB).toFixed(2)
        ),
      },
      redisAdapterConnected: Boolean(health?.redis?.connected),
    };

    console.log('\n=== CollabMD v2 Load Test Report ===');
    console.log(JSON.stringify(report, null, 2));
  } finally {
    for (const c of clients) {
      c.socket.disconnect();
      c.ydoc.destroy();
    }

    if (docId && token) {
      await fetchJson(`${serverUrl}/api/documents/${docId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }

    if (cleanupServer) {
      await cleanupServer(tempEmail);
    }
  }
}

runLoadTest().catch((err) => {
  console.error('[LoadTest] FAILED:', err);
  process.exit(1);
});

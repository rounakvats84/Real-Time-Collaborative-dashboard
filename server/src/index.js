import env, { validateEnv } from './config/env.js';
import http from 'http';
import { Server } from 'socket.io';
import mongoose from 'mongoose';
import { connectDB } from './config/db.js';
import { seedDatabase } from './config/seed.js';
import app from './app.js';
import { registerSocketHandlers } from './sockets/socketHandler.js';
import collaborationStore from './services/collaborationStore.js';
import redisBus from './services/redisBus.js';
import metricsService from './services/metricsService.js';

async function startServer() {
  validateEnv();

  await connectDB();
  await seedDatabase();

  const server = http.createServer(app);
  const io = new Server(server, {
    cors: {
      origin: env.clientUrl.split(',').map((o) => o.trim()),
      credentials: true,
    },
    maxHttpBufferSize: 5 * 1024 * 1024,
  });

  app.set('io', io);
  app.set('collaborationStore', collaborationStore);
  app.set('redisBus', redisBus);
  app.set('metricsService', metricsService);

  const { handleControlEvent } = registerSocketHandlers(io, {
    store: collaborationStore,
    bus: redisBus,
    metrics: metricsService,
  });

  await redisBus.connect(io, {
    onCrdtUpdate: ({ docId, update, userId }) => {
      collaborationStore.applyRemoteInstanceUpdate(docId, update, userId);
    },
    onControl: handleControlEvent,
  });

  server.listen(env.port, () => {
    console.log(
      `CollabMD server [${env.instanceId}] listening on http://localhost:${env.port}`
    );
  });

  const shutdown = async (signal) => {
    console.log(`\nReceived ${signal}. Flushing active documents and shutting down...`);
    try {
      await collaborationStore.flushAll();
      await new Promise((resolve) => io.close(() => resolve()));
      await redisBus.close();
      server.close(async () => {
        await mongoose.connection.close();
        process.exit(0);
      });
    } catch (err) {
      console.error('Error during graceful shutdown:', err);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer().catch((err) => {
  console.error('Failed to start CollabMD server:', err.message || err);
  process.exit(1);
});

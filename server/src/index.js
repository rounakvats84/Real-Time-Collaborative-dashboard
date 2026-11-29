import env, { validateEnv } from './config/env.js';
import http from 'http';
import { Server } from 'socket.io';
import mongoose from 'mongoose';
import { connectDB } from './config/db.js';
import { seedDatabase } from './config/seed.js';
import app from './app.js';
import { registerSocketHandlers } from './socket/socketHandler.js';
import collaborationStore from './services/collaborationStore.js';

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
  });

  app.set('io', io);
  registerSocketHandlers(io);

  server.listen(env.port, () => {
    console.log(`CollabMD server listening on http://localhost:${env.port}`);
  });

  const shutdown = async (signal) => {
    console.log(`\nReceived ${signal}. Flushing active documents and shutting down...`);
    try {
      await collaborationStore.flushAll();
      io.close();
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

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import env from './config/env.js';
import authRoutes from './routes/authRoutes.js';
import documentRoutes from './routes/documentRoutes.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import defaultStore from './services/collaborationStore.js';
import defaultBus from './services/redisBus.js';
import defaultMetrics from './services/metricsService.js';

export function createApp({
  store = defaultStore,
  bus = defaultBus,
  metrics = defaultMetrics,
} = {}) {
  const app = express();

  app.set('collaborationStore', store);
  app.set('redisBus', bus);
  app.set('metricsService', metrics);

  app.use(helmet());
  app.use(
    cors({
      origin: env.clientUrl.split(',').map((o) => o.trim()),
      credentials: true,
    })
  );
  app.use(express.json({ limit: '2mb' }));

  if (env.nodeEnv !== 'test') {
    app.use(morgan('dev'));
  }

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: env.nodeEnv === 'test' ? 1000 : 100,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: { message: 'Too many authentication attempts. Please try again later.' },
    },
  });

  const healthHandler = (_req, res) => {
    const activeBus = app.get('redisBus') || bus;
    res.json({
      status: 'ok',
      service: 'collabmd-server',
      instanceId: activeBus.instanceId || env.instanceId,
      mongo: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
      redis: activeBus.getStatus(),
      timestamp: new Date().toISOString(),
    });
  };

  const metricsHandler = (_req, res) => {
    const activeStore = app.get('collaborationStore') || store;
    const activeBus = app.get('redisBus') || bus;
    const activeMetrics = app.get('metricsService') || metrics;
    res.json(
      activeMetrics.getSnapshot({
        io: app.get('io'),
        store: activeStore,
        bus: activeBus,
      })
    );
  };

  app.get('/health', healthHandler);
  app.get('/api/health', healthHandler);
  app.get('/metrics', metricsHandler);
  app.get('/api/metrics', metricsHandler);

  app.use('/api/auth', authLimiter, authRoutes);
  app.use('/api/documents', documentRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

const app = createApp();
export default app;

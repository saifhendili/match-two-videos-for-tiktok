import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import { Server as SocketServer } from 'socket.io';

import { env, hasGemini, SERVER_ROOT } from './config/env.js';
import { connectDatabase } from './config/db.js';
import { jobRouter } from './routes/jobRoutes.js';
import { mediaRouter } from './routes/mediaRoutes.js';
import { matchRouter } from './routes/matchRoutes.js';
import { notFoundHandler, errorHandler } from './middleware/errors.js';
import { logger } from './utils/logger.js';

const app = express();
const server = http.createServer(app);

const io = new SocketServer(server, {
  cors: {
    origin: env.clientOrigin === '*' ? true : env.clientOrigin.split(',').map((o) => o.trim()),
    methods: ['GET', 'POST'],
  },
});

app.set('io', io);
app.set('trust proxy', 1);

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: false,
  }),
);

app.use(
  cors({
    origin: env.clientOrigin === '*' ? true : env.clientOrigin.split(',').map((o) => o.trim()),
    credentials: true,
  }),
);

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

if (env.nodeEnv !== 'test') {
  app.use(morgan('dev'));
}

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: { message: 'Too many requests, slow down a little.', code: 'rate_limited' } },
});

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    gemini: hasGemini() ? env.geminiModel : 'disabled',
    ytDlp: env.ytdlpPath,
    uptime: Math.round(process.uptime()),
  });
});

app.use('/api/jobs', apiLimiter, jobRouter);
app.use('/api/media', apiLimiter, mediaRouter);
app.use('/api/match', apiLimiter, matchRouter);

const clientDist = path.resolve(SERVER_ROOT, '..', 'client', 'dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get(/^(?!\/api\/).*/, (req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

app.use(notFoundHandler);
app.use(errorHandler);

io.on('connection', (socket) => {
  socket.on('subscribe', (jobId) => {
    if (typeof jobId === 'string' && jobId.length < 128) {
      socket.join(`job:${jobId}`);
      logger.debug('socket subscribed', { jobId, socketId: socket.id });
    }
  });

  socket.on('unsubscribe', (jobId) => {
    if (typeof jobId === 'string') socket.leave(`job:${jobId}`);
  });
});

async function start() {
  try {
    await connectDatabase();
  } catch (error) {
    logger.error('Database connection failed', { message: error.message });
    process.exit(1);
  }

  server.listen(env.port, () => {
    logger.info(`Server listening on http://localhost:${env.port}`);
    logger.info(`Gemini: ${hasGemini() ? env.geminiModel : 'NOT CONFIGURED (heuristic mode)'}`);
  });
}

const shutdown = (signal) => {
  logger.info(`Received ${signal}, shutting down`);
  io.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  logger.error('Unhandled rejection', { reason: message });
});

start();

export { app, server, io };

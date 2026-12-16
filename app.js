import http from 'http';
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';

dotenv.config();
import helmet from 'helmet';
import chatRouter from './routes/route.js';
import { connectMongo } from './config/mongo.js';
import { createSocketServer } from './socket/socket.js';
import { connectRedis } from './config/redis.js';
import { warmUpProviders } from './services/warmup.js';
import authRouter from './routes/auth.route.js';
import biometricRouter from './routes/biometric.route.js';
import sessionsRouter from './routes/sessions.route.js';
import memoryRouter from './routes/memory.route.js';
import { connectMssql } from './config/mssql.js';
import { errorHandler } from './middleware/errorHandler.js';


const app = express();

// ─── Middlewares ───────────────────────────────────────────────────────────────
app.set('trust proxy', 1); // behind Caddy/nginx: correct client IP for rate limiting
app.use(express.json({ limit: '1mb' })); // audio travels over WebSocket, not HTTP JSON
app.use(express.urlencoded({ limit: '1mb', extended: true }));
app.use(cors());
app.use(helmet());

app.get('/health', (_req, res) => res.sendStatus(200));

// ─── HTTP Routes (kept for backward compatibility) ─────────────────────────────
app.use('/api/auth', authRouter);
app.use('/api/anna', chatRouter);
app.use('/api/biometric', biometricRouter);
app.use('/api/sessions', sessionsRouter);
app.use('/api/memory', memoryRouter);
app.use(errorHandler); // must stay after all routes

// ─── Bootstrap ────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3900;

await connectMongo();
await connectMssql(); // fail fast if the DB is unreachable
try {
  await connectRedis();
} catch (err) {
  if (process.env.REDIS_REQUIRED === 'true') throw err;
  console.warn(`[redis] Unavailable (${err.message}) — starting without it. Only the OpenRouter provider needs Redis.`);
}

// Shared server — Express and WebSocket on the same port
const httpServer = http.createServer(app);
createSocketServer(httpServer);

httpServer.listen(PORT, () => {
  console.log(`[HTTP] REST  → http://localhost:${PORT}/api/anna`);
  console.log(`[WS]  Socket → ws://localhost:${PORT}`);
  warmUpProviders(); // initializes configured providers before the first voice message
});
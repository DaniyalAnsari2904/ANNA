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


const app = express();

// ─── Middlewares ───────────────────────────────────────────────────────────────
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ limit: '100mb', extended: true }));
app.use(cors());
app.use(helmet());

// ─── HTTP Routes (kept for backward compatibility) ─────────────────────────────
app.use('/api/anna', chatRouter);

// ─── Bootstrap ────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3900;

await connectMongo();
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
  warmUpProviders(); // pays the Google cold-start cost now, not on the first voice message
});
import http from 'http';
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import helmet from 'helmet';
import chatRouter from './routes/route.js';
import { connectMongo } from './config/mongo.js';
import { createSocketServer } from './socket/socket.js';

dotenv.config();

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

// Shared server — Express and WebSocket on the same port
const httpServer = http.createServer(app);
createSocketServer(httpServer);

httpServer.listen(PORT, () => {
  console.log(`[HTTP] REST  → http://localhost:${PORT}/api/anna`);
  console.log(`[WS]  Socket → ws://localhost:${PORT}`);
});
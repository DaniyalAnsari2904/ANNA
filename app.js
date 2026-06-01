import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import helmet from 'helmet';
import chatRouter from './routes/route.js';

dotenv.config();

const app = express();

// ─── Middlewares ───────────────────────────────────────────────────────────────
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ limit: '100mb', extended: true }));
app.use(cors());
app.use(helmet());

app.use('/api/anna', chatRouter);

// ─── Start Server ──────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3900;

app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});


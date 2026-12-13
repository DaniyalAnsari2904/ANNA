// One-off: flag historic time/date answers that contradict the clock at the time they were said.
// Clock = the user message's createdAt in DEFAULT_TZ. Dry run by default; pass --apply to write.
//   node scripts/backfillTimeFlags.js [--apply]
import dotenv from 'dotenv';
dotenv.config();
import mongoose from 'mongoose';
import { connectMongo } from '../config/mongo.js';
import { Message } from '../models/message.model.js';
import { buildTimeContext, isTimeQuestion, verifyClockAnswer } from '../context/timeContext.js';

const apply = process.argv.includes('--apply');
await connectMongo();

let scanned = 0; let flagged = 0;
const cursor = Message.find({ role: 'assistant', 'context.replyToId': { $exists: true } }).cursor();
for await (const a of cursor) {
  const u = await Message.findById(a.context.replyToId, { content: 1, createdAt: 1 }).lean();
  if (!u || !isTimeQuestion(u.content)) continue;
  scanned += 1;
  const verdict = verifyClockAnswer(a.content, buildTimeContext({ now: new Date(u.createdAt) }));
  if (!verdict || verdict.ok) continue;
  flagged += 1;
  console.log(`[${apply ? 'FLAG' : 'dry'}] "${u.content.slice(0, 50)}" -> "${a.content.slice(0, 70)}" | ${verdict.problems.join('; ')}`);
  if (apply) {
    await Message.updateMany({ _id: { $in: [a._id, a.context.replyToId] } }, { $set: { 'training.include': false }, $addToSet: { 'training.flags': { $each: ['time-sensitive', 'clock-mismatch'] } } });
  }
}
console.log({ scanned, flagged, applied: apply });
await mongoose.disconnect();
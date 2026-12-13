// Repairs assistant rows saved while GEMINI_JSON_MODE=true, e.g. content = '["Kal 9 December hogi."]'.
// Dry run by default:  node scripts/fixJsonReplies.js        Apply:  node scripts/fixJsonReplies.js --apply
import dotenv from 'dotenv';
dotenv.config();
import mongoose from 'mongoose';
import { connectMongo } from '../config/mongo.js';
import { Message } from '../models/message.model.js';

const apply = process.argv.includes('--apply');
await connectMongo();

const textOf = (p) => Array.isArray(p) ? p.filter((x) => typeof x === 'string').join(' ')
  : typeof p === 'object' && p ? (p.reply ?? p.message ?? p.content) : null;

let found = 0; let fixed = 0;
for await (const d of Message.find({ role: 'assistant', content: /^\s*[\[{]/ })) {
  found += 1;
  let t = null;
  try { t = textOf(JSON.parse(d.content)); } catch { /* not JSON */ }
  if (typeof t !== 'string' || !t.trim()) { console.log(`[skip] ${d._id} ${d.content.slice(0, 70)}`); continue; }
  console.log(`[${apply ? 'fix' : 'dry'}] ${d.content.slice(0, 60)}  ->  ${t.trim().slice(0, 60)}`);
  if (apply) { await Message.updateOne({ _id: d._id }, { $set: { content: t.trim() } }); }
  fixed += 1;
}
console.log({ found, fixable: fixed, applied: apply });
await mongoose.disconnect();
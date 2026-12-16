// Repairs assistant rows saved while GEMINI_JSON_MODE=true, e.g. content = '["Kal 9 December hogi."]'.
// Dry run by default:  node scripts/fixJsonArrayReplies.js        Apply:  node scripts/fixJsonArrayReplies.js --apply
import dotenv from 'dotenv';
import { pathToFileURL } from 'node:url';

dotenv.config();

const textOf = (p) => Array.isArray(p) ? p.filter((x) => typeof x === 'string').join(' ')
  : typeof p === 'object' && p ? (p.reply ?? p.message ?? p.content) : null;

/** The text inside a JSON-wrapped reply, or null when the row is not a JSON wrapper (leave it alone). */
export const repair = (content) => {
  const s = String(content ?? '').trim();
  if (!/^[\[{]/.test(s)) return null;
  let t = null;
  try { t = textOf(JSON.parse(s)); } catch { return null; }
  return typeof t === 'string' && t.trim() ? t.trim() : null;
};

const main = async () => {
  const { default: mongoose } = await import('mongoose');
  const { connectMongo } = await import('../config/mongo.js');
  const { Message } = await import('../models/message.model.js');
  const apply = process.argv.includes('--apply');
  await connectMongo();

  let found = 0; let fixed = 0;
  for await (const d of Message.find({ role: 'assistant', content: /^\s*[\[{]/ })) {
    found += 1;
    const t = repair(d.content);
    if (!t) { console.log(`[skip] ${d._id} ${d.content.slice(0, 70)}`); continue; }
    console.log(`[${apply ? 'fix' : 'dry'}] ${d.content.slice(0, 60)}  ->  ${t.slice(0, 60)}`);
    if (apply) { await Message.updateOne({ _id: d._id }, { $set: { content: t } }); }
    fixed += 1;
  }
  console.log({ found, fixable: fixed, applied: apply });
  await mongoose.disconnect();
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
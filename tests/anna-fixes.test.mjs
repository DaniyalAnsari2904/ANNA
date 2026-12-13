// Run: node --experimental-test-module-mocks --test tests/
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const silent = { info() {}, warn() {}, error() {} };
mock.module('../utils/logger.js', { defaultExport: silent });

// ── Mongo / Redis / providers are mocked: these tests need no services ──
const dbCalls = { findOne: [], count: 0 };
const dbState = { last: null, stored: 0 };
mock.module('../models/message.model.js', {
  namedExports: {
    Message: {
      findOne: (filter, proj, opts) => { dbCalls.findOne.push({ filter, proj, opts }); return { sort: () => ({ lean: async () => dbState.last }) }; },
      countDocuments: async () => { dbCalls.count += 1; return dbState.stored; },
    },
  },
});
const redisState = { status: 'ready', n: 0, seeded: null };
mock.module('../config/redis.js', {
  defaultExport: {
    get status() { return redisState.status; },
    incrby: async (_k, by) => (redisState.n += by),
    set: async (_k, v) => { redisState.seeded = v; redisState.n = v; },
    expire: async () => 1,
  },
});
const sttState = { text: 'Mjhe bss ye btao abhi time kya hua hai?' };
mock.module('../providers/stt/index.js', {
  namedExports: { getSttProvider: async () => ({ transcribe: async () => ({ text: sttState.text, confidence: 0.9, language: 'hi-IN', provider: 'fake', model: 'm' }) }) },
});
const ttsLog = [];
mock.module('../providers/tts/index.js', {
  namedExports: {
    getTtsProvider: async () => ({
      synthesize: async (text) => {
        ttsLog.push(text);
        await new Promise((r) => setTimeout(r, text.length > 30 ? 5 : 40)); // later chunks can finish first
        return { buffer: Buffer.from(text), mimeType: 'audio/mpeg', provider: 'fake', voice: 'v', chars: text.length, languageCode: 'hi-IN' };
      },
    }),
  },
});

const { buildTimeContext, renderTimeBlock, isTimeQuestion, verifyClockAnswer } = await import('../context/timeContext.js');
const { detectLanguageStyle } = await import('../utils/styleDetector.js');
const { SentenceSplitter } = await import('../utils/sentenceStream.js');
const { detectGap } = await import('../context/gapDetector.js');
const { nextTurnIndexes } = await import('../services/turnCounter.js');
const { processInteractionStream } = await import('../services/voicePipeline.js');

// Real moment from the bug report: 05:56:30Z == 11:26 AM IST, Tuesday 8 Dec 2026
const NOW = new Date('2026-12-08T05:56:30.505Z');

test('time context is server-side IST and complete', () => {
  const c = buildTimeContext({ now: NOW, tz: 'Asia/Kolkata' });
  assert.equal(c.hour, 11); assert.equal(c.minute, 26);
  assert.equal(c.weekday, 'tuesday'); assert.equal(c.month, 12); assert.equal(c.day, 8);
  assert.match(c.human, /Tuesday/); assert.match(c.human, /11:26/); assert.match(c.human, /2026/);
  assert.match(renderTimeBlock(c), /never guess/i);
  assert.equal(buildTimeContext({ now: NOW, tz: 'Not/AZone' }).tz, 'UTC'); // bad tz never throws
});

test('the logged hallucination is caught; correct answers pass', () => {
  const c = buildTimeContext({ now: NOW, tz: 'Asia/Kolkata' });
  const bad = verifyClockAnswer("It's 7:15 PM on Wednesday, May 22nd. Sab theek chal raha hai wahan?", c);
  assert.equal(bad.ok, false); assert.ok(bad.problems.length >= 3);
  assert.equal(verifyClockAnswer('Abhi 11:26 AM ho rahe hain, Tuesday 8 December.', c).ok, true);
  assert.equal(verifyClockAnswer('11:30 AM, bas kuch minute upar', c).ok, true);   // within tolerance
  assert.equal(verifyClockAnswer('Ye IST ke hisaab se hai.', c), null);              // no checkable claim
  assert.equal(verifyClockAnswer('Abhi 11:26 PM hai', c).ok, false);                 // AM/PM wrong
});

test('time-question detector on real logged messages', () => {
  for (const q of ["Hey Anna! What's the time?", 'Mjhe bss ye btao abhi time kya hua hai?', '7:15 AM ya PM aur date kya hai?', 'Aur ye time kis according hai mtlb utc ya ist?']) assert.ok(isTimeQuestion(q), q);
  for (const q of ['Mujhe bhook lagi hai', 'I am tired today', 'kya kar rahi ho']) assert.ok(!isTimeQuestion(q), q);
});

test('Hinglish detector labels the logged user messages correctly', () => {
  assert.equal(detectLanguageStyle('Mjhe bss ye btao abhi time kya hua hai?').isHinglish, true);
  assert.equal(detectLanguageStyle('7:15 AM ya PM aur date kya hai?').isHinglish, true);
  assert.equal(detectLanguageStyle('Aur ye time kis according hai mtlb utc ya ist?').isHinglish, true);
  assert.equal(detectLanguageStyle("Hey Anna! What's the time?").language, 'english');
  assert.equal(detectLanguageStyle('मुझे बस ये बताओ').script, 'devanagari');
  assert.equal(detectLanguageStyle('Main office ja rahi hoon aaj').isHinglish, true);
  assert.equal(detectLanguageStyle('I am going to the office').isHinglish, false);
});

test('gap: measured against the PREVIOUS message (no skip), scoped, first-time handled', async () => {
  dbState.last = { createdAt: new Date(NOW.getTime() - 72_000) };
  const g = await detectGap({ userId: 'u1', before: NOW });
  assert.equal(g.tier, 'recent'); assert.equal(g.minutesAgo, 1);
  const call = dbCalls.findOne.at(-1);
  assert.equal(call.opts, undefined, 'no skip/options');
  assert.ok(call.filter.createdAt.$lt); assert.equal(call.filter.userId, 'u1');

  dbState.last = { createdAt: new Date(NOW.getTime() - 3 * 3_600_000) };
  assert.equal((await detectGap({ before: NOW })).tier, 'few_hours');
  dbState.last = null;
  assert.equal((await detectGap({ before: NOW })).tier, 'first_time');
});

test('turn index increments past the history cap and re-seeds from Mongo', async () => {
  redisState.n = 0; dbState.stored = 0;
  assert.deepEqual(await nextTurnIndexes({ sessionId: 's1' }), { user: 0, assistant: 1 });
  assert.deepEqual(await nextTurnIndexes({ sessionId: 's1' }), { user: 2, assistant: 3 });
  for (let i = 0; i < 30; i++) await nextTurnIndexes({ sessionId: 's1' });
  assert.equal((await nextTurnIndexes({ sessionId: 's1' })).user, 64); // was stuck at 20 before
  redisState.n = 0; dbState.stored = 10; // Redis flushed, 10 rows already stored
  assert.deepEqual(await nextTurnIndexes({ sessionId: 's2' }), { user: 10, assistant: 11 });
  redisState.status = 'end'; dbState.stored = 7; // Redis down -> Mongo fallback
  assert.deepEqual(await nextTurnIndexes({ sessionId: 's3' }), { user: 7, assistant: 8 });
  redisState.status = 'ready';
});

test('sentence splitter: lossless under any chunking, no split on 7.15, danda, first-chunk speed', () => {
  const text = "Abhi 7.15 ho rahe hain, sab set hai? Haan bilkul. Chalo phir milte hain kal subah! मैं ठीक हूँ। तुम बताओ क्या चल रहा है";
  for (let step = 1; step <= 9; step++) {
    const sp = new SentenceSplitter(); const out = [];
    for (let i = 0; i < text.length; i += step) out.push(...sp.push(text.slice(i, i + step)));
    out.push(...sp.flush());
    assert.equal(out.join(' ').replace(/\s+/g, ' '), text.replace(/\s+/g, ' '), `step ${step}`);
    assert.ok(!out.some((c) => /7\.$/.test(c)), 'split inside 7.15');
  }
  const sp = new SentenceSplitter();
  assert.deepEqual(sp.push('Hey, kaise ho? '), ['Hey, kaise ho?']); // first chunk ships as soon as it is a sentence
  assert.deepEqual(sp.push('Ok. '), []);                           // tiny fragments wait to be merged
});

test('streaming pipeline: audio starts before the LLM finishes, chunks arrive in order', async () => {
  ttsLog.length = 0; sttState.text = 'Mjhe bss ye btao abhi time kya hua hai?';
  const received = []; let llmDone = null; let firstChunkAt = null; const t0 = Date.now();
  const deltas = ['Abhi 11:26 AM ', 'ho rahe hain, ', 'Tuesday 8 December. ', 'Sab theek hai ', 'na? ', 'Chalo batao kya plan hai aaj ka ', 'din?'];

  const r = await processInteractionStream({
    input: { type: 'audio', mimeType: 'audio/webm', data: Buffer.from('x').toString('base64') },
    context: { sessionId: 's', userId: 'u' },
    runChatStream: async ({ onDelta }) => {
      for (const d of deltas) { await new Promise((x) => setTimeout(x, 60)); onDelta(d); }
      llmDone = Date.now() - t0;
      return { reply: deltas.join(''), persisted: Promise.resolve(), assistantMessageId: 'a1', llmFirstTokenMs: 60, streamed: true };
    },
    onAudioChunk: async (c) => { firstChunkAt ??= Date.now() - t0; received.push(c); },
  });

  assert.ok(received.length >= 2, 'multiple chunks');
  assert.deepEqual(received.map((c) => c.seq), received.map((_, i) => i), 'in order');
  assert.ok(firstChunkAt < llmDone, `first audio ${firstChunkAt}ms must precede LLM end ${llmDone}ms`);
  assert.equal(received.map((c) => c.text).join(' ').replace(/\s+/g, ' '), deltas.join('').replace(/\s+/g, ' ').trim());
  assert.equal(r.outputModality, 'audio'); assert.equal(r.degraded, false);
  assert.ok(r.timings.ttfaMs <= r.timings.totalMs); assert.equal(r.tts.chunks, received.length);
});

test('streaming pipeline: non-streaming fallback still speaks the whole reply', async () => {
  const received = [];
  const r = await processInteractionStream({
    input: { type: 'audio', mimeType: 'audio/webm', data: Buffer.from('x').toString('base64') },
    runChatStream: async () => ({ reply: 'Us date ki koi baat nahi mili.', persisted: null, assistantMessageId: null, streamed: false }),
    onAudioChunk: async (c) => received.push(c),
  });
  assert.equal(received.length, 1); assert.equal(r.outputModality, 'audio');
});
// Run: node --experimental-test-module-mocks --test tests/*.test.mjs
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const silent = { info() {}, warn() {}, error() {} };
mock.module('../utils/logger.js', { defaultExport: silent });

const llm = { reply: '', calls: [], fail: false, delay: 0 };
mock.module('../providers/llm/gemini.js', {
  namedExports: {
    generate: async (messages, opts) => {
      llm.calls.push({ messages, opts });
      if (llm.delay) await new Promise((r) => setTimeout(r, llm.delay));
      if (llm.fail) throw new Error('boom');
      return { content: llm.reply, model: 'm1' };
    },
  },
});
mock.module('../models/message.model.js', { namedExports: { Message: {} } });
mock.module('../config/mongo.js', { namedExports: { connectMongo: async () => {} } });

process.env.LLM_PROVIDER = 'gemini';
const { parseEmotion } = await import('../providers/emotion/llm.provider.js');
const { getEmotion } = await import('../providers/emotion/index.js');
const { repair } = await import('../scripts/fixJsonArrayReplies.js');

const GOOD = '{"scores":{"joy":0.7,"sadness":0,"anger":0,"fear":0,"surprise":0.1,"disgust":0,"neutral":0.2},"valence":0.6,"arousal":0.4}';

test('parseEmotion: valid, fenced, and prose-wrapped JSON', () => {
  const a = parseEmotion(GOOD);
  assert.equal(a.top, 'joy'); assert.equal(a.valence, 0.6);
  assert.equal(parseEmotion('```json\n' + GOOD + '\n```').top, 'joy');
  assert.equal(parseEmotion('Here you go: ' + GOOD + ' hope it helps').top, 'joy');
});

test('parseEmotion: rejects wrong shapes, clamps and normalises numbers', () => {
  assert.equal(parseEmotion('["joy"]'), null);                       // the bare-array failure seen in the logs
  assert.equal(parseEmotion('not json'), null);
  assert.equal(parseEmotion('{"scores":{"joy":0,"sadness":0}}'), null); // all zero
  const b = parseEmotion('{"scores":{"joy":5,"neutral":5},"valence":9,"arousal":-3}');
  assert.equal(b.scores.joy + b.scores.neutral, 1); assert.equal(b.valence, 1); assert.equal(b.arousal, 0);
  assert.equal(parseEmotion('{"scores":{"anger":1}}').valence <= 1, true);
});

test('getEmotion (llm): user text only, JSON mode, tagged llm-classifier', async () => {
  delete process.env.EMOTION_PROVIDER; llm.reply = GOOD; llm.calls.length = 0;
  const e = await getEmotion('Aaj bahut accha din tha!');
  assert.equal(e.source, 'llm-classifier'); assert.equal(e.top, 'joy'); assert.equal(e.raw.model, 'm1');
  const call = llm.calls[0];
  assert.equal(call.opts.json, true);
  assert.equal(call.messages.at(-1).content, 'Aaj bahut accha din tha!');
  assert.ok(!call.messages.some((m) => /persona|Anna/i.test(m.content)), 'no persona prompt leaks into labeling');
});

test('getEmotion never throws: provider error, garbage, none, unknown', async () => {
  llm.fail = true; assert.equal(await getEmotion('hi'), null); llm.fail = false;
  llm.reply = '["x"]'; assert.equal(await getEmotion('hi'), null);
  process.env.EMOTION_PROVIDER = 'none'; assert.equal(await getEmotion('hi'), null);
  process.env.EMOTION_PROVIDER = 'bogus'; assert.equal(await getEmotion('hi'), null);
  delete process.env.EMOTION_PROVIDER;
});

test('repair: array and {"reply"} rows are fixed, real text is left alone', () => {
  assert.equal(repair('["Kal 9 December 2026 hogi, Hetal. Kuch khaas plan hai kya?"]'), 'Kal 9 December 2026 hogi, Hetal. Kuch khaas plan hai kya?');
  assert.equal(repair('["Haan.", "Bilkul."]'), 'Haan. Bilkul.');
  assert.equal(repair('{"reply":"Sab theek hai"}'), 'Sab theek hai');
  assert.equal(repair('[not json'), null);
  assert.equal(repair('Abhi 2:26 pm ho rahe hain'), null);
});
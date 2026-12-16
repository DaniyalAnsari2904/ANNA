// Run: node --experimental-test-module-mocks --test tests/*.test.mjs
// Verifies the WebSocket protocol + modality mirroring with mocked LLM/STT/TTS/DB.
import { test, mock, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import WebSocket from 'ws';

process.env.WS_ALLOW_ANON = 'true'; // this suite connects as an anonymous dev socket (?userId=u1&sessionId=s1)

const calls = { runChat: [], stt: 0, tts: 0, outcome: [] };
let inFlight = 0;
let maxInFlight = 0;
const state = { sttText: 'kesi ho', ttsFails: false };

const silent = { info() {}, warn() {}, error() {} };
mock.module('../utils/logger.js', { defaultExport: silent });

// socket.js now pulls in the session/memory services: keep real Redis/MSSQL out of this mocks-only suite
mock.module('../config/redis.js', { defaultExport: { status: 'end', on() {} } });
mock.module('../config/mssql.js', { namedExports: { getPool: () => { throw new Error('MSSQL must not be touched by anonymous sockets'); }, sql: {}, connectMssql: async () => {} } });

mock.module('../services/chat.service.js', {
  namedExports: {
    runChat: async (args) => {
      calls.runChat.push(args);
      inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 20));
      inFlight -= 1;
      return { reply: 'Main theek hoon 😊 tum batao?', persisted: Promise.resolve(), assistantMessageId: 'a1', userMessageId: 'u1' };
    },
    runChatStream: async (args) => {
      calls.runChat.push(args);
      for (const d of ['Main theek hoon 😊 ', 'tum batao kya chal raha hai? ', 'Sab badhiya na?']) { await new Promise((r) => setTimeout(r, 5)); args.onDelta(d); }
      return { reply: 'Main theek hoon 😊 tum batao kya chal raha hai? Sab badhiya na?', persisted: Promise.resolve(), assistantMessageId: 'a1', userMessageId: 'u1', streamed: true, llmFirstTokenMs: 5 };
    },
  },
});
mock.module('../providers/stt/index.js', {
  namedExports: {
    getSttProvider: async () => ({
      transcribe: async () => { calls.stt += 1; return { text: state.sttText, confidence: 0.91, language: 'hi-IN', provider: 'fake', model: 'm' }; },
    }),
  },
});
mock.module('../providers/tts/index.js', {
  namedExports: {
    getTtsProvider: async () => ({
      synthesize: async (text) => {
        calls.tts += 1;
        if (state.ttsFails) throw new Error('tts down');
        return { buffer: Buffer.from('FAKEMP3:' + text), mimeType: 'audio/mpeg', provider: 'fake', voice: 'v', chars: text.length };
      },
    }),
  },
});
mock.module('../services/voiceLog.service.js', {
  namedExports: { recordVoiceOutcome: async (o) => { calls.outcome.push(o); } },
});

let server, port;
before(async () => {
  const { createSocketServer } = await import('../socket/socket.js');
  server = http.createServer();
  createSocketServer(server);
  await new Promise((r) => server.listen(0, r));
  port = server.address().port;
});
after(() => { server.closeAllConnections?.(); server.close(); });

const connect = () => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://localhost:${port}/?sessionId=s1&userId=u1`);
  const inbox = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    const w = waiters.shift();
    return w ? w(m) : inbox.push(m);
  });
  ws.next = () => new Promise((res) => { const m = inbox.shift(); return m ? res(m) : waiters.push(res); });
  ws.once('open', async () => { await ws.next(); resolve(ws); }); // swallow 'ready'
  ws.once('error', reject);
});
const reset = () => { calls.runChat.length = 0; calls.stt = 0; calls.tts = 0; calls.outcome.length = 0; state.ttsFails = false; state.sttText = 'kesi ho'; };

test('text in -> text out, no STT/TTS', async () => {
  reset();
  const ws = await connect();
  ws.send(JSON.stringify({ type: 'text', text: 'Kesi ho?', id: 'x1' }));
  const m = await ws.next();
  assert.equal(m.type, 'text');
  assert.equal(m.id, 'x1');
  assert.match(m.text, /theek/);
  assert.equal(calls.stt, 0);
  assert.equal(calls.tts, 0);
  assert.equal(calls.runChat[0].inputModality, 'text');
  assert.notEqual(calls.runChat[0].sessionId, 's1');
  assert.equal(calls.runChat[0].userId, null);
  assert.equal(calls.runChat[0].stt, null);
  assert.equal(calls.runChat[0].turnIndex, undefined, 'anonymous sockets use the legacy turn counter');
  ws.close();
});

test('anonymous dev socket: no stored chats, no session events, session.new rotates the ad-hoc session', async () => {
  reset();
  const ws = await connect();
  ws.send(JSON.stringify({ type: 'text', text: 'one' }));
  assert.equal((await ws.next()).type, 'text'); // no session.created before it
  ws.send(JSON.stringify({ type: 'session.new', id: 'n1' }));
  const cleared = await ws.next();
  assert.equal(cleared.type, 'session.cleared');
  assert.equal(cleared.id, 'n1');
  ws.send(JSON.stringify({ type: 'text', text: 'two' }));
  assert.equal((await ws.next()).type, 'text');
  assert.notEqual(calls.runChat[0].sessionId, 's1');
  assert.equal(calls.runChat[0].userId, null);
  assert.notEqual(calls.runChat[1].sessionId, calls.runChat[0].sessionId);
  ws.close();
});

test('audio in -> audio out, transcript logged with STT data', async () => {
  reset();
  const ws = await connect();
  ws.send(JSON.stringify({ type: 'audio', mimeType: 'audio/webm', data: Buffer.from('abc').toString('base64'), id: 'a1' }));
  const m = await ws.next();
  assert.equal(m.type, 'audio');
  assert.equal(m.id, 'a1');
  assert.equal(m.transcript, 'kesi ho');
  assert.equal(m.mimeType, 'audio/mpeg');
  const spoken = Buffer.from(m.data, 'base64').toString();
  assert.ok(spoken.startsWith('FAKEMP3:'));
  assert.ok(!/😊/u.test(spoken), 'emoji must be stripped before TTS');
  const arg = calls.runChat[0];
  assert.equal(arg.message, 'kesi ho');
  assert.equal(arg.inputModality, 'audio');
  assert.equal(arg.stt.confidence, 0.91);
  assert.equal(arg.stt.audioBytes, 3);
  assert.equal(typeof arg.stt.latencyMs, 'number');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.outcome[0].outputModality, 'audio');
  assert.equal(calls.outcome[0].assistantMessageId, 'a1');
  ws.close();
});

test('audio in with stream:true -> ordered audio_chunk frames, then audio_end', async () => {
  reset();
  const ws = await connect();
  ws.send(JSON.stringify({ type: 'audio', mimeType: 'audio/webm', data: Buffer.from('abc').toString('base64'), id: 's1', stream: true }));
  const chunks = [];
  let m;
  do { m = await ws.next(); if (m.type === 'audio_chunk') chunks.push(m); } while (m.type === 'audio_chunk');
  assert.equal(m.type, 'audio_end');
  assert.equal(m.id, 's1');
  assert.equal(m.transcript, 'kesi ho');
  assert.ok(chunks.length >= 2);
  assert.deepEqual(chunks.map((c) => c.seq), chunks.map((_, i) => i));
  assert.ok(chunks.every((c) => c.mimeType === 'audio/mpeg' && c.data));
  assert.ok(!chunks.some((c) => /😊/u.test(Buffer.from(c.data, 'base64').toString())));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.outcome[0].outputModality, 'audio');
  assert.equal(typeof calls.outcome[0].timings.ttfaMs, 'number');
  ws.close();
});

test('TTS failure degrades to text instead of losing the reply', async () => {
  reset(); state.ttsFails = true;
  const ws = await connect();
  ws.send(JSON.stringify({ type: 'audio', mimeType: 'audio/webm', data: Buffer.from('abc').toString('base64') }));
  const m = await ws.next();
  assert.equal(m.type, 'text');
  assert.equal(m.degraded, true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.outcome[0].degraded, true);
  assert.equal(calls.outcome[0].outputModality, 'text');
  ws.close();
});

test('empty transcript -> NO_SPEECH error, chat never called', async () => {
  reset(); state.sttText = '';
  const ws = await connect();
  ws.send(JSON.stringify({ type: 'audio', mimeType: 'audio/webm', data: Buffer.from('abc').toString('base64') }));
  const m = await ws.next();
  assert.equal(m.type, 'error');
  assert.equal(m.code, 'NO_SPEECH');
  assert.equal(calls.runChat.length, 0);
  ws.close();
});

test('bad json, ping, legacy "message" alias', async () => {
  reset();
  const ws = await connect();
  ws.send('not json');
  assert.equal((await ws.next()).code, 'BAD_JSON');
  ws.send(JSON.stringify({ type: 'ping' }));
  assert.equal((await ws.next()).type, 'pong');
  ws.send(JSON.stringify({ type: 'message', text: 'hi' }));
  assert.equal((await ws.next()).type, 'text');
  ws.close();
});

test('turns on one connection are processed serially', async () => {
  reset(); maxInFlight = 0;
  const ws = await connect();
  for (let i = 0; i < 3; i++) ws.send(JSON.stringify({ type: 'text', text: `m${i}`, id: String(i) }));
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await ws.next()).id);
  assert.deepEqual(ids, ['0', '1', '2']);
  assert.equal(maxInFlight, 1);
  ws.close();
});
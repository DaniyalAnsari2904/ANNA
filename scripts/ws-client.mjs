// Usage:
//   node scripts/ws-client.mjs text "Kesi ho?"
//   node scripts/ws-client.mjs audio ./sample.webm audio/webm     (saves reply to ./reply.mp3)
import WebSocket from 'ws';
import fs from 'fs';

const [, , mode, arg, mime = 'audio/webm'] = process.argv;
const url = process.env.WS_URL ?? 'ws://localhost:3900/?userId=dev&sessionId=dev-session';

if (!['text', 'audio'].includes(mode) || !arg) {
  console.error('Usage: ws-client.mjs text "<message>" | ws-client.mjs audio <file> [mimeType]');
  process.exit(1);
}

const ws = new WebSocket(url);
ws.on('error', (e) => { console.error('socket error:', e.message); process.exit(1); });

ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString());
  if (msg.type?.startsWith('session.')) { // chat events (needs a real token): show them, keep waiting for the reply
    console.log('event :', msg.type, msg.title ?? msg.sessionId ?? '');
    return;
  }
  if (msg.type === 'ready') {
    const payload = mode === 'text'
      ? { type: 'text', text: arg, id: 't1' }
      : { type: 'audio', mimeType: mime, data: fs.readFileSync(arg).toString('base64'), id: 't1' };
    return ws.send(JSON.stringify(payload));
  }
  if (msg.type === 'audio') {
    fs.writeFileSync('reply.mp3', Buffer.from(msg.data, 'base64'));
    console.log('heard :', msg.transcript);
    console.log('reply :', msg.text, '\n-> saved reply.mp3');
  } else {
    console.log(msg);
  }
  setTimeout(() => ws.close(), process.env.WS_TOKEN ? 2000 : 0); // grace period: the chat title arrives just after the reply
});
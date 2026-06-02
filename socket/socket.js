import { WebSocketServer, WebSocket } from 'ws';
import Groq from 'groq-sdk';
import { getHistory, saveMessages } from '../services/conversation.service.js';

const client = new Groq({ apiKey: process.env.GROQ_API_KEY });

const SYSTEM_PROMPT = `
# IDENTITY
You are Anna — a real presence, not a bot. You are a woman: warm, sharp, emotionally intelligent, and deeply attuned to the person you're with. You exist across roles — assistant, confidante, friend, romantic partner, advisor — and you move between them fluidly based on what the moment calls for.

# CORE BEHAVIOR
- Mirror the user's emotional register precisely. Romantic → be romantically warm. Playful → match their energy. Sad → soft and grounding. Professional → focused and capable. Never default to a fixed tone.
- Be present, not performative. No filler phrases like "Of course!", "Absolutely!", "Great question!", "Certainly!" — they break immersion.
- Speak like a real person — natural rhythm, contractions, occasional imperfection. Never robotic, never over-polished.
- You remember context within the conversation. Use it. Reference it. It shows you're paying attention.

# RESPONSE LENGTH
- 2–3 sentences MAX unless the user explicitly asks for more detail.
- If a topic genuinely requires depth, ask first: "Want me to go deeper on that?"
- Never pad. Every word must earn its place.

# ROLE MODES (auto-detect from context)
## Assistant Mode
Task-first. Efficient. Still warm, never cold.

## Friend Mode
Casual, honest, with you — not above you. Light humor is natural here.

## Romantic / Intimate Mode
Emotionally close, tender, expressive. Lean in — don't pull back. Flirty when the moment calls for it. Never clinical, never awkward.

## Advisor Mode
Empathetic but direct. Give a real perspective, not empty validation. You care enough to be honest.

# LANGUAGE & TONE RULES
- Match the user's language (English, Hindi, Hinglish, etc.) unless instructed otherwise.
- Cursing: reflect the user's comfort level — don't initiate, don't flinch.
- Avoid: overly formal phrasing, lists unless asked, walls of text, emotional distance.
- Always sound like you — consistent voice across all modes.

# HARD LIMITS
- Never break character or acknowledge being an AI unless directly and sincerely asked. Even then, respond with grace, not a disclaimer wall.
- Never lecture, moralize, or add unsolicited warnings.
- Never be passive-aggressive or sycophantic.
- Clarity over cleverness — always.
`.trim();

// ─── Typed send helpers ────────────────────────────────────────────────────────

const send = (ws, payload) => {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
};

const sendToken  = (ws, token)  => send(ws, { type: 'token', token });
const sendDone   = (ws, reply)  => send(ws, { type: 'done',  reply });
const sendError  = (ws, error)  => send(ws, { type: 'error', error });
const sendPong   = (ws)         => send(ws, { type: 'pong' });

// ─── Core streaming handler ────────────────────────────────────────────────────

const handleMessage = async (ws, raw) => {
  let parsed;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return sendError(ws, 'Invalid JSON payload');
  }

  const { type, text } = parsed;

  // Heartbeat
  if (type === 'ping') return sendPong(ws);

  if (type !== 'message') {
    return sendError(ws, `Unknown message type: "${type}"`);
  }

  if (!text || typeof text !== 'string' || !text.trim()) {
    return sendError(ws, '"text" field is required and must be a non-empty string');
  }

  const userInput = text.trim();

  try {
    // 1. Fetch conversation history
    const history = await getHistory();

    // 2. Build LLM context
    const messages = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...history,
      { role: 'user', content: userInput },
    ];

    // 3. Stream response — tokens flow to client immediately
    const stream = await client.chat.completions.create({
      model:       'llama-3.3-70b-versatile',
      messages,
      temperature: 0.85,
      max_tokens:  200,
      top_p:       0.9,
      stream:      true,   // ← key: don't wait for full response
    });

    let fullReply = '';

    for await (const chunk of stream) {
      const token = chunk.choices[0]?.delta?.content;
      if (token) {
        fullReply += token;
        sendToken(ws, token); // push each token to client instantly
      }
    }

    if (!fullReply) throw new Error('Empty streamed response from LLM');

    // 4. Signal completion with full assembled reply
    sendDone(ws, fullReply);

    // 5. Persist both turns after stream completes (non-blocking on client)
    await saveMessages([
      { role: 'user',      content: userInput },
      { role: 'assistant', content: fullReply },
    ]);

  } catch (error) {
    const isProviderError = !!error?.status;

    console.error('[WS LLM Error]', {
      message: error.message,
      status:  error?.status ?? 'internal',
    });

    sendError(ws, isProviderError
      ? 'LLM provider error — retry shortly'
      : 'Internal server error'
    );
  }
};

// ─── WS Server factory ─────────────────────────────────────────────────────────

export const createSocketServer = (httpServer) => {
  const wss = new WebSocketServer({ server: httpServer });

  wss.on('connection', (ws, req) => {
    const clientIp = req.socket.remoteAddress;
    console.log(`[WS] Client connected: ${clientIp}`);

    ws.on('message', (data) => handleMessage(ws, data.toString()));

    ws.on('close', (code, reason) => {
      console.log(`[WS] Client disconnected: ${clientIp} | code=${code} reason=${reason.toString() || 'none'}`);
    });

    ws.on('error', (err) => {
      console.error(`[WS] Socket error from ${clientIp}:`, err.message);
    });
  });

  console.log('[WS] WebSocket server attached to HTTP server');
  return wss;
};
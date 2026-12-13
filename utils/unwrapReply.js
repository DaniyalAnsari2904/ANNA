// Safety net for plain-text mode: if a provider ever hands back JSON (forced JSON mode, a model
// inventing a wrapper like [{"response":"..."}]), extract the text instead of storing/speaking JSON.
const TEXT_KEYS = ['reply', 'response', 'text', 'message', 'content'];

const pick = (x) => {
  if (typeof x === 'string') return x;
  if (x && typeof x === 'object' && !Array.isArray(x)) return TEXT_KEYS.map((k) => x[k]).find((t) => typeof t === 'string');
  return undefined;
};

/** Returns the reply text. Anything that is not clearly a JSON wrapper around text is returned unchanged. */
export const unwrapReply = (raw) => {
  const s = String(raw ?? '').trim();
  if (!/^[\[{]/.test(s)) return s;
  let v;
  try { v = JSON.parse(s); } catch { return s; }
  const parts = (Array.isArray(v) ? v : [v]).map(pick);
  if (!parts.length || parts.some((p) => typeof p !== 'string' || !p.trim())) return s;
  return parts.map((p) => p.trim()).join(' ');
};
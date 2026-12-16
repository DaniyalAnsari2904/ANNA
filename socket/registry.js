// userId -> open sockets. Lets HTTP routes and background jobs (titles, deletes, renames) push
// events to every device a user has open, without importing the WebSocket server itself.
const byUser = new Map();
const OPEN = 1; // ws.readyState === WebSocket.OPEN

export const register = (userId, ws) => {
  if (!userId) return;
  if (!byUser.has(userId)) byUser.set(userId, new Set());
  byUser.get(userId).add(ws);
};

export const unregister = (userId, ws) => {
  const set = byUser.get(userId);
  if (!set) return;
  set.delete(ws);
  if (!set.size) byUser.delete(userId);
};

export const sendToUser = (userId, payload) => {
  const set = byUser.get(userId);
  if (!set) return 0;
  const data = JSON.stringify(payload);
  let n = 0;
  for (const ws of set) {
    if (payload.type === 'session.deleted' && ws.sessionId === payload.sessionId) {
      ws.sessionId = null;
      ws.resume = false;
      ws.fresh = true;
    }
    if (ws.readyState === OPEN) { ws.send(data); n += 1; }
  }
  return n;
};

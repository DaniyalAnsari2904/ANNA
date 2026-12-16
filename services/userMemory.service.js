import { createHash, randomUUID } from 'node:crypto';
import redisClient from '../config/redis.js';
import * as repo from '../repositories/userMemoryRepo.js';
import { getLlm } from '../providers/llm/index.js';
import { AppError } from '../utils/errors.js';
import { normId } from '../utils/ids.js';
import logger from '../utils/logger.js';

/*
 * ANNA's memory of a user — the Claude-memory idea, built for ANNA:
 *   - Seeded from the profile (signup / login), then grows from what the user tells her.
 *   - Only things the USER stated. Nothing is inferred, and sensitive topics are never learned from chat.
 *   - Visible and editable: list / add / edit / delete / switch off (routes/memory.route.js).
 *   - Deleting a chat forgets what was learned in it.
 * Stored in MSSQL (structured, per-user). Injected into the per-turn context, so the system prompt
 * stays static and cacheable. The ids of the facts used are logged on each reply for training audits.
 */

const cfg = () => ({
  enabled: process.env.MEMORY_ENABLED !== 'false',
  autoLearn: process.env.MEMORY_AUTO_LEARN !== 'false',
  maxFacts: Number(process.env.MEMORY_MAX_FACTS || 100),
  injectMax: Number(process.env.MEMORY_INJECT_MAX || 40),
  injectChars: Number(process.env.MEMORY_INJECT_MAX_CHARS || 1500),
  extractPerHour: Number(process.env.MEMORY_EXTRACT_MAX_PER_HOUR || 30),
});

const CATEGORIES = new Set(['identity', 'preference', 'people', 'work', 'interest', 'routine', 'other']);
const LEARNABLE_KEYS = new Set(['nickname', 'city', 'occupation', 'language']); // singleton facts the chat may replace
const CACHE_TTL = 3600;
const isDup = (e) => e?.number === 2601 || e?.number === 2627;

const redisUp = () => redisClient.status === 'ready';
const safeRedis = async (fn, fallback = null) => {
  if (!redisUp()) return fallback;
  try { return await fn(redisClient); }
  catch (err) { logger.warn('[memory] Redis call failed', { message: err.message }); return fallback; }
};
const cacheKey = (userId) => `umem:${userId}`;
const invalidate = (userId) => safeRedis((r) => r.del(cacheKey(userId)));

// ─── Text hygiene ─────────────────────────────────────────────────────────────
/** One line, no control chars, no square brackets (they delimit the prompt block), length-capped. */
export const cleanFact = (t, max = 200) =>
  String(t ?? '')
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/\[/g, '(').replace(/\]/g, ')')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

export const hashText = (t) =>
  createHash('sha256')
    .update(String(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim())
    .digest('hex');

// Secrets and identifiers: never stored, not even when the user types them into the memory screen.
const SECRETS = [
  /\b(password|passcode|otp|pin number|aadhaar|aadhar|pan card|passport|ssn|social security|credit card|debit card|cvv|account number|ifsc)\b/i,
  /\b\d{10,}\b/,
  /[\w.+-]+@[\w-]+\.[\w.]+/,
];
// Sensitive topics: never learned automatically from chat (the user can still add them by hand).
const SENSITIVE = [
  /\b(diagnos\w*|depress\w*|anxiety|bipolar|schizo\w*|adhd|autis\w*|cancer|diabet\w*|hiv|aids|asthma|epilep\w*|pregnan\w*|medication|therapy|therapist|surgery|disease|disorder|illness|disabled|disability|suicid\w*|self[- ]?harm|panic attack|anorex\w*|bulimi\w*)\b/i,
  /\b(muslim|hindu|christian|sikh|buddhist|jewish|jain|atheist|agnostic|religio\w*|church|mosque|gurudwara|islam\w*|quran|bible)\b/i,
  /\b(bjp|democrat\w*|republican|political party|votes? for|voted|politic\w*)\b/i,
  /\b(gay|lesbian|bisexual|transgender|queer|lgbt\w*|homosexual|sexual orientation|sexually|sex life|virgin|hookup|porn\w*)\b/i,
  /\b(salary|income|earns?|loan|debt|owes?|net worth|bankrupt\w*|credit score|mortgage)\b/i,
  /(?:₹|rs\.?|inr|\$|usd)\s*\d/i,
  /\b(visa|immigra\w*|citizenship|asylum|refugee|caste|dalit)\b/i,
  /\b(arrested|convict\w*|jail|prison|criminal|abuse[dr]?|assault\w*|rape\w*|molest\w*|violence|violent)\b/i,
  // minors: age under 18, school grade
  /\b(1[0-7]|[1-9])[- ]?(years?|yrs?)[- ]?old\b/i,
  /\b(aged?|is|am|i'm)\s*(1[0-7]|[1-9])\s*(years?|yrs?|y\/o)\b/i,
  /\b(class|grade|std|standard)\s*(1[0-2]|[1-9])(th|st|nd|rd)?\b/i,
  /\b(high school|middle school|primary school|secondary school|school student)\b/i,
];
const hasSecret = (t) => SECRETS.some((re) => re.test(t));
export const isSensitive = (t) => hasSecret(t) || SENSITIVE.some((re) => re.test(t));

const langName = (code) => {
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code; }
  catch { return code; }
};

// ─── Writes shared by profile sync, chat learning and the API ─────────────────
async function upsertKeyed({ userId, key, text, category, source, sessionId = null, replaceable }) {
  const hash = hashText(text);
  const existing = await repo.findByKey(userId, key);
  try {
    if (!existing) {
      await repo.insert({ id: randomUUID(), userId, key, text, hash, category, source, sessionId });
      return 'added';
    }
    if (!replaceable.includes(existing.source)) return 'kept';   // the user's own edit wins
    if (existing.text === text) return 'same';
    await repo.update(userId, existing.id, { text, hash, category, source, sessionId });
    return 'updated';
  } catch (err) {
    if (isDup(err)) return 'duplicate'; // same text already stored elsewhere, or lost a race
    throw err;
  }
}

// ─── Profile -> memory (called on signup and login) ───────────────────────────
/** Never throws: a memory problem must never block signup or login. */
export async function syncProfile({ userId, fullName, language }) {
  userId = normId(userId);
  if (!userId) return;
  try {
    const name = cleanFact(fullName, 120);
    const lang = cleanFact(language, 10);
    if (name) {
      await upsertKeyed({ userId, key: 'name', category: 'identity', source: 'profile',
        text: `The user's name is ${name}.`, replaceable: ['profile'] });
    }
    if (lang) {
      await upsertKeyed({ userId, key: 'language', category: 'preference', source: 'profile',
        text: `The user's preferred language is ${langName(lang)}.`, replaceable: ['profile'] });
    }
    await invalidate(userId);
  } catch (err) {
    logger.warn('[memory] Profile sync failed', { message: err.message, userId });
  }
}

// ─── Memory -> prompt ─────────────────────────────────────────────────────────
async function loadState(userId) {
  const cached = await safeRedis((r) => r.get(cacheKey(userId)));
  if (cached) {
    try { return JSON.parse(cached); } catch { /* fall through and rebuild */ }
  }
  const [enabled, rows] = await Promise.all([repo.getEnabled(userId), repo.list(userId)]);
  const state = { enabled, facts: rows.map((f) => ({ id: f.id, text: f.text })) };
  await safeRedis((r) => r.set(cacheKey(userId), JSON.stringify(state), 'EX', CACHE_TTL));
  return state;
}

/** -> { text, factIds } for the per-turn context, or null. Never throws. */
export async function getPromptBlock({ userId }) {
  try {
    userId = normId(userId);
    const c = cfg();
    if (!userId || !c.enabled) return null;
    const state = await loadState(userId);
    if (!state.enabled || !state.facts.length) return null;

    const picked = [];
    let chars = 0;
    for (const f of state.facts.slice(0, c.injectMax)) {
      if (chars + f.text.length > c.injectChars) break;
      picked.push(f);
      chars += f.text.length;
    }
    if (!picked.length) return null;

    const text = [
      '[WHAT YOU KNOW ABOUT THE USER — from their profile and what they told you earlier. Background only, not something they just said]',
      ...picked.map((f) => `- ${f.text}`),
      'Use this naturally and only when it fits; never recite it. Do not ask for anything already listed (for example their name). If the user contradicts it, trust the user.',
      '[END USER MEMORY]',
    ].join('\n');
    return { text, factIds: picked.map((f) => f.id) };
  } catch (err) {
    logger.warn('[memory] Prompt block failed', { message: err.message });
    return null;
  }
}

// ─── Chat -> memory (after the reply is out) ──────────────────────────────────
const PERSONAL = [
  /\b(i am|i'm|im|i was|i live|i work|i study|i like|i love|i hate|i prefer|i have|i've|my|mine|call me|remember|don'?t forget)\b/i,
  /\b(mera|meri|mere|main|mai|mujhe|mujhko|hamara|humara|naam|yaad rakh\w*|mat bhulna|bhulna mat|rehta|rehti|rahta|rahti|karta|karti)\b/i,
  /(मैं|मेरा|मेरी|मेरे|मुझे|मुझको|नाम|याद रख)/,
];
const looksPersonal = (t) => String(t ?? '').trim().length >= 6 && PERSONAL.some((re) => re.test(t));

const EXTRACT_SYSTEM = `You maintain a small long-term memory about a user for a companion assistant named Anna.
From the USER's latest message, extract durable personal facts the user EXPLICITLY stated about themselves, or explicitly asked to be remembered: what they want to be called, the city they live in, their job or studies, language preference, names of family or friends and who they are, hobbies and interests, likes and dislikes, pets, regular routines, goals.
Rules:
- Only what the user said. Never infer or guess. Never treat Anna's words as facts.
- Durable facts only. Skip moods, one-off plans, questions, small talk and anything about Anna.
- Never extract: health or mental health, religion, politics, sexual orientation or sexual activity, money or income or debts, immigration status, caste, crime, abuse, self-harm, anyone's age or school grade if under 18, phone numbers, emails, addresses, ID or card numbers, passwords.
- Write each fact as one short English sentence, third person, starting with "The user" (for example "The user's sister is named Pooja."). Keep names and local words as the user wrote them.
- "key" is optional and only one of: nickname, city, occupation, language. Use it when the fact replaces an existing fact of that kind. Otherwise null.
- "category" is one of: identity, preference, people, work, interest, routine, other.
- Existing facts are listed so you do not repeat them.
Reply with ONLY a JSON array, empty if nothing qualifies: [{"key":null,"category":"people","fact":"The user's sister is named Pooja."}]`;

function parseFacts(content) {
  const s = String(content ?? '').replace(/```(?:json)?/gi, '');
  const a = s.indexOf('[');
  const b = s.lastIndexOf(']');
  if (a < 0 || b <= a) return [];
  let arr;
  try { arr = JSON.parse(s.slice(a, b + 1)); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((x) => x && typeof x === 'object' && typeof x.fact === 'string')
    .slice(0, 5)
    .map((x) => ({
      key: LEARNABLE_KEYS.has(x.key) ? x.key : null,
      category: CATEGORIES.has(x.category) ? x.category : 'other',
      text: cleanFact(x.fact),
    }));
}

async function underRateLimit(userId, max) {
  const bucket = Math.floor(Date.now() / 3_600_000);
  const n = await safeRedis(async (r) => {
    const k = `umem:rl:${userId}:${bucket}`;
    const v = await r.incr(k);
    if (v === 1) await r.expire(k, 3700);
    return v;
  }, 0); // no Redis: allow
  return n <= max;
}

/** Never throws. Returns { added, updated } or null when nothing was attempted. */
export async function learnFromTurn({ userId, sessionId, userText, assistantText }) {
  try {
    const c = cfg();
    userId = normId(userId);
    sessionId = normId(sessionId);
    if (!userId || !c.enabled || !c.autoLearn || !looksPersonal(userText)) return null;

    const state = await loadState(userId);
    if (!state.enabled) return null;
    if (state.facts.length >= c.maxFacts) {
      logger.info('[memory] Fact limit reached, not learning', { userId, max: c.maxFacts });
      return null;
    }
    if (!(await underRateLimit(userId, c.extractPerHour))) {
      logger.info('[memory] Extraction rate limit hit', { userId });
      return null;
    }

    const known = state.facts.slice(0, 40).map((f) => `- ${f.text}`).join('\n') || '(none yet)';
    const llm = await getLlm();
    const res = await llm.generate(
      [
        { role: 'system', content: EXTRACT_SYSTEM },
        { role: 'user', content:
          `Existing facts:\n${known}\n\nAnna said: ${cleanFact(assistantText, 300) || '(nothing)'}\n` +
          `User said: ${cleanFact(userText, 600)}` },
      ],
      { maxOutputTokens: 500, json: false },
    );

    let added = 0;
    let updated = 0;
    let total = state.facts.length;
    for (const f of parseFacts(res?.content)) {
      if (f.text.length < 8 || isSensitive(f.text) || total >= c.maxFacts) continue;
      if (f.key) {
        const r = await upsertKeyed({ userId, key: f.key, text: f.text, category: f.category,
          source: 'chat', sessionId, replaceable: ['chat', 'profile'] });
        if (r === 'added') { added += 1; total += 1; } else if (r === 'updated') updated += 1;
        continue;
      }
      const hash = hashText(f.text);
      try {
        await repo.insert({ id: randomUUID(), userId, text: f.text, hash, category: f.category, source: 'chat', sessionId });
        added += 1;
        total += 1;
      } catch (err) {
        if (!isDup(err)) throw err; // already remembered
      }
    }
    if (added || updated) {
      await invalidate(userId);
      logger.info('[memory] Learned from chat', { userId, sessionId, added, updated });
    }
    return { added, updated };
  } catch (err) {
    logger.warn('[memory] Learning failed', { message: err.message });
    return null;
  }
}

// ─── API operations (routes/memory.route.js) ──────────────────────────────────
const publicFact = (f) => ({
  id: f.id, text: f.text, category: f.category, source: f.source,
  createdAt: f.createdAt, updatedAt: f.updatedAt,
});

export async function listFacts(userId) {
  const [enabled, rows] = await Promise.all([repo.getEnabled(userId), repo.list(userId)]);
  return { enabled, max: cfg().maxFacts, facts: rows.map(publicFact) };
}

export async function addFact(userId, { text, category }) {
  const t = cleanFact(text);
  if (t.length < 3) throw new AppError(400, 'INVALID_FACT', 'Memory text is too short');
  if (hasSecret(t)) throw new AppError(400, 'SECRET_NOT_ALLOWED', 'ANNA does not store passwords, ID numbers or contact details');
  if ((await repo.count(userId)) >= cfg().maxFacts) throw new AppError(409, 'MEMORY_FULL', 'Memory is full — delete something first');
  const id = randomUUID();
  try {
    await repo.insert({ id, userId, text: t, hash: hashText(t), category: CATEGORIES.has(category) ? category : 'other', source: 'user' });
  } catch (err) {
    if (isDup(err)) throw new AppError(409, 'ALREADY_REMEMBERED', 'ANNA already remembers this');
    throw err;
  }
  await invalidate(userId);
  return publicFact(await repo.getById(userId, id));
}

export async function editFact(userId, id, { text, category }) {
  const existing = await repo.getById(userId, id);
  if (!existing) throw new AppError(404, 'NOT_FOUND', 'Memory not found');
  const t = cleanFact(text);
  if (t.length < 3) throw new AppError(400, 'INVALID_FACT', 'Memory text is too short');
  if (hasSecret(t)) throw new AppError(400, 'SECRET_NOT_ALLOWED', 'ANNA does not store passwords, ID numbers or contact details');
  try {
    // An edit makes it the user's own fact: automatic learning and profile sync will not overwrite it.
    await repo.update(userId, id, {
      text: t, hash: hashText(t), source: 'user', sessionId: null,
      category: CATEGORIES.has(category) ? category : existing.category,
    });
  } catch (err) {
    if (isDup(err)) throw new AppError(409, 'ALREADY_REMEMBERED', 'ANNA already remembers this');
    throw err;
  }
  await invalidate(userId);
  return publicFact(await repo.getById(userId, id));
}

export async function removeFact(userId, id) {
  if (!(await repo.remove(userId, id))) throw new AppError(404, 'NOT_FOUND', 'Memory not found');
  await invalidate(userId);
}

export async function clearAll(userId) {
  const n = await repo.removeAll(userId);
  await invalidate(userId);
  return n;
}

export async function setEnabled(userId, enabled) {
  await repo.setEnabled(userId, enabled);
  await invalidate(userId);
}

export async function forgetSession(userId, sessionId) {
  try {
    const n = await repo.removeBySession(userId, sessionId);
    if (n) await invalidate(userId);
    return n;
  } catch (err) {
    logger.warn('[memory] forgetSession failed', { message: err.message, sessionId });
    return 0;
  }
}
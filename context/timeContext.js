import logger from '../utils/logger.js';

const DEFAULT_TZ = () => process.env.DEFAULT_TZ || 'Asia/Kolkata'; // later: per-user tz from MSSQL

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

const parts = (now, tz) => {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', weekday: 'long',
  });
  const o = Object.fromEntries(f.formatToParts(now).map((p) => [p.type, p.value]));
  return {
    hour: Number(o.hour) % 24, minute: Number(o.minute), day: Number(o.day),
    month: Number(o.month), year: Number(o.year), weekday: o.weekday.toLowerCase(),
  };
};

/** Authoritative clock for one turn. Computed server-side: the LLM has no clock. */
export function buildTimeContext({ now = new Date(), tz = DEFAULT_TZ(), locale = 'en-IN' } = {}) {
  let zone = tz;
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); }
  catch { logger.warn('[time] Invalid timezone, falling back to UTC', { tz }); zone = 'UTC'; }

  const human = new Intl.DateTimeFormat(locale, {
    timeZone: zone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(now);
  const tzName = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' })
    .formatToParts(now).find((p) => p.type === 'timeZoneName')?.value ?? zone;

  return { iso: now.toISOString(), tz: zone, tzName, human, ...parts(now, zone) };
}

/** Goes in the per-turn context block, never in the (cacheable) system prompt. */
export const renderTimeBlock = (t) =>
  `Current date/time: ${t.human} (${t.tzName}, ${t.tz}). ` +
  'For any question about the time, date, day or timezone, answer ONLY from this value. Never guess.';

export const isTimeQuestion = (text = '') =>
  /\b(time|date|day|today|tonight|month|year|timezone|baje|baj|tareek\w*|tarikh|taarikh|aaj|kal|din|mahina|mahine|abhi)\b/i.test(text) &&
  /\b(what|which|kya|kitne|kitna|kaun\w*|konsa|btao|batao|bata|tell|hua|hai|ho)\b/i.test(text) &&
  /\b(time|date|day|baje|tareek\w*|tarikh|taarikh|din|month|mahina|timezone|ist|utc)\b/i.test(text);

/**
 * Checks a reply against the clock it was generated under. Returns null when the reply
 * makes no checkable claim, else { ok, problems[] }. Used to flag hallucinated
 * time/date answers so they never reach the fine-tuning set.
 */
export function verifyClockAnswer(reply = '', clock) {
  const problems = [];
  let checked = false;
  const text = reply.toLowerCase();

  for (const m of text.matchAll(/\b(\d{1,2})[:.](\d{2})\b/g)) {
    const h = Number(m[1]); const min = Number(m[2]);
    if (h > 23 || min > 59) continue;
    checked = true;
    const diff = Math.abs(((h % 12) * 60 + min) - ((clock.hour % 12) * 60 + clock.minute));
    if (Math.min(diff, 720 - diff) > 5) problems.push(`time ${m[0]} != ${clock.hour}:${String(clock.minute).padStart(2, '0')}`);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 6);
    const wantsPm = clock.hour >= 12;
    if (/^\s*pm\b/.test(after) && !wantsPm) problems.push('PM but clock is AM');
    if (/^\s*am\b/.test(after) && wantsPm) problems.push('AM but clock is PM');
  }

  const wd = WEEKDAYS.find((d) => text.includes(d));
  if (wd) { checked = true; if (wd !== clock.weekday) problems.push(`weekday ${wd} != ${clock.weekday}`); }

  const mo = MONTHS.findIndex((n) => new RegExp(`\\b${n}\\b`).test(text));
  if (mo >= 0) { checked = true; if (mo + 1 !== clock.month) problems.push(`month ${MONTHS[mo]} != ${MONTHS[clock.month - 1]}`); }

  return checked ? { ok: problems.length === 0, problems } : null;
}
/**
 * Detects if the user is asking ANNA to recall past conversations.
 * Returns { isMemoryQuery, type, dateHints }
 */

const RECALL_PATTERNS = [
  // Hindi date-based recall
  /(\d{1,2})\s*(tareek|tarikh)\s*(ko|wali|ki)?\s*(kya|hum|baat|kuch|hua|the|thi)/i,
  /(\d{1,2})\s*(ko)\s*(hum|kya|baat|hua|thi|the|kr|kar)/i,

  // last message / convo
  /last\s*(message|msg|baat|cheez)/i,
  /pichli?\s*(baat|convo|mulaqat|baar|message)/i,
  /hmare?\s*(last|pichle?)\s*(convo|baat|chat|message)/i,
  /kya\s*(kaha\s*tha|bola\s*tha|likha\s*tha|likh\s*tha)/i,
  /remind\s*me|mujhe\s*yaad\s*dilao/i,

  // English recall
  /what\s*(did\s*i|was\s*my)\s*(say|said|sent|last|message)/i,
  /our\s*(last|latest|recent)\s*(conv|chat|talk|baat)/i,
  /what\s*(were\s*we|was\s*the)\s*(talking|discussing|conversation)/i,
  /tell\s*me\s*(about\s*)?(our|the)\s*(last|previous|recent)/i,

  // search
  /search.*(message|baat|chat)/i,
  /exact\s*(convo|baat|message|conversation)/i,
  /exact\s*wording/i,

  // memory test
  /memory\s*(test|check)/i,
  /yaad\s*(hai|h)\s*(tujhe|tumhe|kya)/i,
  /btao.*(\d{1,2})\s*(ko|tareek|tarikh)/i,

  // Add to RECALL_PATTERNS:
  /exact\s*(message|bola|kaha|likha|words?|wording)/i,
  /mene?\s*(kya|jo)\s*(exact|exactly|bola|kaha|likha)\s*(tha|hai)?/i,
  /kya\s*(bola|kaha|likha)\s*(tha|hai)?\s*(mene?|maine?)/i,
  /(\d{1,2})\s*(tareek|tarikh).*(message|msg|baat|mssge|mssg|talks?|convo)/i,
  /(\d{1,2})\s*(ke|ki|ka).*(message|baat|mssge|talks?)/i,
];

const DATE_PATTERNS = {
  relative: /(\d+)\s*(day|din|week|hafte?|month|mahine?)\s*(ago|pehle|pahle|back)/i,
  explicit: /(\d{1,2})\s*(tareek|tarikh|th|st|nd|rd|ko)?(?:\s+(\w+))?/i,
  fullDate: /(\d{4}[\/\-]\d{1,2}[\/\-]\d{1,2}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})/,
  monthName: /(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s+\d{1,2}(?:\s*,?\s*\d{4})?/i,
  range: /between\s+(.+?)\s+and\s+(.+?)(?:\s|$)/i,
};

const MONTH_MAP = {
  jan:1, feb:2, mar:3, apr:4, may:5, jun:6,
  jul:7, aug:8, sep:9, oct:10, nov:11, dec:12,
};

function extractDateHints(text) {
  const hints = {};

  // Relative: "3 din pehle"
  const rel = text.match(DATE_PATTERNS.relative);
  if (rel) {
    return { type: 'relative', amount: parseInt(rel[1]), unit: rel[2].toLowerCase() };
  }

  // Range: "between X and Y"
  const range = text.match(DATE_PATTERNS.range);
  if (range) {
    return { type: 'range', from: range[1].trim(), to: range[2].trim() };
  }

  // Full date: "2025-06-12" or "12/06/2025"
  const full = text.match(DATE_PATTERNS.fullDate);
  if (full) {
    return { type: 'explicit', rawDate: full[0] };
  }

  // Month name: "june 12" or "12 june"
  const month = text.match(DATE_PATTERNS.monthName);
  if (month) {
    return { type: 'explicit', rawDate: month[0] };
  }

  // Day only: "12 tareek", "12 ko"
  const dayOnly = text.match(/(\d{1,2})\s*(tareek|tarikh|th|st|nd|rd|ko)/i);
  if (dayOnly) {
    return { type: 'dayOnly', day: parseInt(dayOnly[1]) };
  }

  return Object.keys(hints).length ? hints : null;
}

export function detectMemoryIntent(text) {
  const isMemoryQuery = RECALL_PATTERNS.some(p => p.test(text));
  if (!isMemoryQuery) return { isMemoryQuery: false };

  const dateHints = extractDateHints(text);

  return {
    isMemoryQuery: true,
    type: dateHints?.type ?? 'latest',
    dateHints,
  };
}
const SCRIPTS = [
  ['hi-IN', /[\u0900-\u097F]/gu], // Devanagari (Marathi shares this script; defaults to Hindi)
  ['bn-IN', /[\u0980-\u09FF]/gu],
  ['pa-IN', /[\u0A00-\u0A7F]/gu],
  ['gu-IN', /[\u0A80-\u0AFF]/gu],
  ['od-IN', /[\u0B00-\u0B7F]/gu],
  ['ta-IN', /[\u0B80-\u0BFF]/gu],
  ['te-IN', /[\u0C00-\u0C7F]/gu],
  ['kn-IN', /[\u0C80-\u0CFF]/gu],
  ['ml-IN', /[\u0D00-\u0D7F]/gu],
];

const NAMES = {
  'hi-IN': 'Hindi', 'bn-IN': 'Bengali', 'pa-IN': 'Punjabi', 'gu-IN': 'Gujarati', 'od-IN': 'Odia',
  'ta-IN': 'Tamil', 'te-IN': 'Telugu', 'kn-IN': 'Kannada', 'ml-IN': 'Malayalam',
};

const detectFromScript = (text = '') => {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (!letters) return null;
  let best = null;
  let bestCount = 0;
  for (const [code, re] of SCRIPTS) {
    const n = text.match(re)?.length ?? 0;
    if (n > bestCount) { best = code; bestCount = n; }
  }
  return best && bestCount / letters >= 0.3 ? best : null;
};

/** Script of the transcript wins; then the STT's own code; otherwise null (use default). */
export const resolveLanguage = (stt, text) => {
  const scripted = detectFromScript(text);
  if (scripted) return scripted;
  const code = stt?.languageCode;
  return typeof code === 'string' && /^[a-z]{2}-IN$/i.test(code) ? code : null;
};

/** Appended to the system prompt for the current turn. Empty for English. */
export const languageInstruction = (code) => {
  const name = NAMES[code];
  if (!name) return '';
  return `\n\nThe user is speaking ${name}. Reply in ${name}, written in its native script (never Romanized). `
    + 'English words that are normally used as-is may stay in Latin script. '
    + 'Keep the reply short: one or two sentences, because it will be spoken aloud.';
};

/** Short reminder attached to the current user turn; beats the Romanized chat history. */
export const turnLanguageNote = (code) => {
  const name = NAMES[code];
  return name
    ? `\n\n[Write the reply in ${name}, in its native script only. Do not write ${name} words in Roman letters.]`
    : '';
};
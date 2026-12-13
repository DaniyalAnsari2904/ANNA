/**
 * Deterministic language/script labels for both user and assistant turns.
 * Replaces LLM self-reported labels, which described the *reply* but were stored on the
 * *user* message too (so "Mjhe bss ye btao..." was saved as isHinglish:false).
 */
const DEVANAGARI = /[\u0900-\u097F]/gu;
const LATIN = /[A-Za-z]/g;

// Romanized-Hindi function words + common spelling shortcuts seen in chat.
const HINDI_ROMAN = new Set((
  'hai hain ho hu hoon tha thi the kya kyu kyun kyon kaise kaisa kaisi kab kahan kaha kaun kisne kis kitna kitne kitni ' +
  'mai main mein me mujhe mjhe mujhko tum tumhe tmhe tumhara tera mera meri apna aap aapka hum humein hamara ' +
  'ye yeh wo woh yahan wahan aur ya par lekin magar toh to bhi hi nahi nahin na mat ' +
  'abhi ab aaj kal phir fir bas bss sirf bahut bohot bhot thoda thodi zyada kam sab kuch koi ' +
  'ka ki ke ko se ne pe wala wali bata btao batao bol bolo suno dekho chalo chal ruko ' +
  'kar karo kiya karna kr krna hua hui hue gaya gayi gaye raha rahi rahe diya liya de do le lo ' +
  'ja jao jana accha achha acha theek thik sahi galat baat baatein kaam ghar log pyaar yaar dost bhai'
).split(/\s+/));

const AMBIGUOUS = new Set(['to', 'the', 'me', 'main', 'do', 'le', 'na', 'ho', 'hi', 'ya', 'ab', 'par', 'bas', 'kam', 'tha', 'the', 'de', 'ka', 'ki', 'ke', 'ko', 'se', 'ne', 'pe', 'is', 'hu']);

const tokens = (text) => text.toLowerCase().match(/[a-z']+/g) ?? [];

export function detectLanguageStyle(text = '') {
  const dev = text.match(DEVANAGARI)?.length ?? 0;
  const lat = text.match(LATIN)?.length ?? 0;
  const letters = dev + lat;
  if (!letters) return { language: null, script: null, isHinglish: false };

  const devRatio = dev / letters;
  const script = devRatio > 0.9 ? 'devanagari' : devRatio > 0.1 ? 'mixed' : 'latin';

  if (script === 'devanagari') return { language: 'hindi', script, isHinglish: false };
  if (script === 'mixed') return { language: 'hinglish', script, isHinglish: true };

  const toks = tokens(text);
  // Words that are also common English ("to", "the", "main", "do"...) never count on their own.
  const strong = toks.filter((t) => HINDI_ROMAN.has(t) && !AMBIGUOUS.has(t)).length;
  const isHinglish = strong >= 2 || (strong >= 1 && toks.length <= 3);

  return { language: isHinglish ? 'hinglish' : 'english', script, isHinglish };
}
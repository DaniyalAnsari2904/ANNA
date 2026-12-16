// Correct common conversational slips. Avoid global word substitutions such as
// "kar" -> "karo" (which would break "main kar rahi hoon").
export function annaVoice(text) {
  if (!text || /[\x60"“”‘’]|https?:\/\/|^\s*>/m.test(text)) return text;
  if (!/[\u0900-\u097f]|\b(mai[n]?|mujhe|kya|ho|hoon|hu|hun|hai|tum|tujhe|kaise|kaisi|samajh|bataunga|karunga|dunga|sununga|bata|yaar)\b/i.test(text)) return text;
  return text
    .replace(/\b(raha|sakta|karta|chahta|bolta|sochta|samajhta|gaya) (hoo?n|hu|hun)\b/gi,
      (_, verb, aux) => (verb.toLowerCase() === 'gaya' ? 'gayi' : verb.slice(0, -1) + 'i') + ' ' + aux)
    .replace(/(^|[.!?,]\s*)(main )?(samajh|bhool) gaya(?=[.!?,]|$)/gi, '$1$2$3 gayi')
    .replace(/\b(bata|kar|d|sun|samjha)unga\b/gi, '$1ungi')
    .replace(/(रहा|सकता|करता|चाहता|गया) (हूँ|हूं)/gu, (_, verb, aux) => (verb === 'गया' ? 'गई' : verb.slice(0, -1) + 'ी') + ' ' + aux)
    .replace(/(^|[।.!?,]\s*)समझ गया(?=[।.!?,]|$)/gu, '$1समझ गई')
    .replace(/\b(tu|tera|tere|teri|tujhe|tujhse)\b/gi, word => {
      const form = { tu:'tum', tera:'tumhara', tere:'tumhare', teri:'tumhari', tujhe:'tumhe', tujhse:'tumse' }[word.toLowerCase()];
      return /^[A-Z]/.test(word) ? 'T' + form.slice(1) : form;
    })
    .replace(/\btum kaisa hai\b/gi, 'tum kaise ho')
    .replace(/\b(tum (?:(?:kaise|kaisi|kahan|kaha|theek|kaun) )?)hai\b/gi, '$1ho')
    .replace(/\b(hai) tum(?=[,.!?]|$)/gi, 'ho tum')
    .replace(/(^|[.!?,]\s*)(bata|bol)(?=[,!?.]|$|\s+(?:kya|kaise|kaisa|kaisi|kab|kyun|kahan|na)\b)/gi, '$1$2o')
    .replace(/(बताऊँ|करूँ|दूँ)गा/gu, '$1गी')
    .replace(/(^|[।.!?,]\s*)बता(?=[।,!?.]|$)/gu, '$1बताओ')
    .replace(/(^|[\s।,!?])(तू|तेरा|तेरी|तेरे|तुझे)(?=[\s।,!?]|$)/gu,
      (_, prefix, word) => prefix + ({ तू:'तुम', तेरा:'तुम्हारा', तेरी:'तुम्हारी', तेरे:'तुम्हारे', तुझे:'तुम्हें' }[word]));
}

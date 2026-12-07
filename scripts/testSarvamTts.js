import 'dotenv/config';
import { writeFile } from 'node:fs/promises';
import { synthesize } from '../providers/tts/sarvam.js';

const cases = [
  { text: 'Hello Daniyal, this is ANNA speaking.', languageCode: 'en-IN' },
  { text: 'नमस्ते, मैं अन्ना हूँ। आज मैं आपकी कैसे मदद कर सकती हूँ?', languageCode: 'hi-IN' },
];

for (const [i, c] of cases.entries()) {
  const r = await synthesize(c.text, { languageCode: c.languageCode });
  const file = `./tts-test-${i}.${process.env.SARVAM_TTS_CODEC ?? 'mp3'}`;
  await writeFile(file, r.audio);
  console.log(`${c.languageCode}: ${r.latencyMs}ms, ${r.audioBytes} bytes, voice=${r.voice} -> ${file}`);
}
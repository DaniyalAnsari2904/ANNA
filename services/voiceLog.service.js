import { Message } from '../models/message.model.js';

/**
 * Records the voice outcome on the assistant turn AFTER the reply was sent,
 * so logging never adds latency. The user turn (STT data) is already written
 * by runChat in the same insert as the transcript.
 */
export const recordVoiceOutcome = async ({ assistantMessageId, outputModality, degraded, tts, timings }) => {
  if (!assistantMessageId) return; // e.g. memory short-circuit turns are not persisted

  const $set = {
    'modality.output': outputModality,
    'voice.degraded':  !!degraded,
    'voice.timings':   timings,
  };
  if (tts) $set['voice.tts'] = tts;

  await Message.updateOne({ _id: assistantMessageId }, { $set });
};

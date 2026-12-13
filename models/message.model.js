import mongoose from 'mongoose';

const messageSchema = new mongoose.Schema(
  {
    // ── Identity ──────────────────────────────────────────────
    userId:    { type: String, index: true },
    sessionId: { type: String, index: true }, // group turns into sessions

    // ── Core ──────────────────────────────────────────────────
    role:    { type: String, enum: ['user', 'assistant'], required: true },
    content: { type: String, required: true },

    // ── Language & Style ─────────────────────────────────────
    // Critical for training — teaches model which register to use when
    language: {
      detected:  { type: String }, // 'english', 'hindi', 'hinglish'
      script:    { type: String }, // 'latin', 'devanagari', 'mixed'
    },
    style: {
      register:  { type: String, enum: ['formal', 'casual', 'banter', 'emotional', 'task', 'romantic', 'advisory'] },
      hasAbuse:  { type: Boolean, default: false }, // friendly gali vs hostile — training signal
      hasCursing:{ type: Boolean, default: false },
      isHinglish:{ type: Boolean, default: false },
      length:    { type: String, enum: ['short', 'medium', 'long'] }, // <10 / 10-50 / 50+ words
    },

    // ── Emotion (Hume AI) ────────────────────────────────────
    // Store full Hume output + derived summary for fast querying
    emotion: {
      source:    { type: String, enum: ['hume', 'llm-guess', 'llm-classifier'] }, // who produced the label — filter 'llm-guess' out of training
      raw:       { type: Object },   // full Hume response blob
      top:       { type: String },   // e.g. 'joy', 'sadness', 'anger'
      scores: {
        joy:        Number,
        sadness:    Number,
        anger:      Number,
        fear:       Number,
        surprise:   Number,
        disgust:    Number,
        neutral:    Number,
      },
      valence:   { type: Number },   // -1 to 1 (negative → positive)
      arousal:   { type: Number },   // 0 to 1 (calm → excited)
    },

    // ── Mood (session-level derived) ─────────────────────────
    // Running mood state — set by your context layer, not Hume
    mood: {
      current:   { type: String, enum: ['happy', 'sad', 'frustrated', 'playful', 'anxious', 'neutral', 'romantic'] },
      shift:     { type: String, enum: ['improved', 'worsened', 'stable'] }, // vs previous turn
      intensity: { type: Number, min: 0, max: 1 },
    },

    // ── Conversation Context ──────────────────────────────────
    context: {
      gapTier:      { type: String }, // 'recent', 'hours', 'days', 'week'
      hoursAgo:     { type: Number },
      isReEngagement: { type: Boolean, default: false },
      turnIndex:    { type: Number }, // position in session (0-based)
      replyToId:    { type: mongoose.Schema.Types.ObjectId }, // links assistant reply to user msg
    },

    // ── Provider / Model Metadata ─────────────────────────────
    // Essential for Phase 3 — know which model generated each response
    meta: {
      provider:   { type: String }, // 'openrouter', 'groq', 'claude'
      model:      { type: String }, // exact model slug
      latencyMs:  { type: Number },
      firstTokenMs: { type: Number }, // streaming: time to first LLM token
      clock: { iso: { type: String }, tz: { type: String } }, // server time the LLM was given — audit time/date answers
      promptTokens:  { type: Number },
      outputTokens:  { type: Number },
    },

    // ── Modality & Voice ──────────────────────────────────────
    // input/output mirror each other today (audio in -> audio out), but are
    // stored separately so a degraded turn (TTS failed -> text) stays visible.
    modality: {
      input:  { type: String, enum: ['text', 'audio'] },
      output: { type: String, enum: ['text', 'audio'] },
    },
    voice: {
      // `content` on a user turn is the raw STT transcript — never overwrite it.
      // Confidence lets Phase 3 filter noisy transcripts out of the training set.
      stt: {
        provider:   { type: String },
        model:      { type: String },
        confidence: { type: Number },
        language:   { type: String },
        audioBytes: { type: Number },
        latencyMs:  { type: Number },
      },
      tts: {
        provider:   { type: String },
        voice:      { type: String },
        chars:      { type: Number },
        languageCode: { type: String },
        chunks:       { type: Number },
        failedChunks: { type: Number },
        spokenText: { type: String }, // what was actually voiced (after markdown/emoji stripping)
        latencyMs:  { type: Number },
      },
      clientTranscript: { type: String }, // reference text from the client; `content` stays the STT transcript
      degraded: { type: Boolean },
      timings: {
        sttMs:   { type: Number },
        llmMs:   { type: Number },
        llmFirstTokenMs: { type: Number },
        ttfaMs:  { type: Number }, // time to first audio — the number the user actually feels
        ttsMs:   { type: Number },
        totalMs: { type: Number },
      },
    },

    // ── Training Labels ───────────────────────────────────────
    // Populate these via a review/feedback pipeline — gold data for fine-tuning
    training: {
      include:       { type: Boolean, default: true },   // flag to exclude bad turns
      quality:       { type: Number, min: 1, max: 5 },   // human-rated response quality
      idealResponse: { type: String },                    // corrected response if quality was poor
      flags:         [{ type: String }],                  // 'off-persona', 'wrong-language', 'too-long'
    },
  },
  { timestamps: true }
);

// ── Indexes ───────────────────────────────────────────────────
messageSchema.index({ userId: 1, createdAt: -1 });           // history fetch (user known)
messageSchema.index({ createdAt: -1 });                      // history/gap fetch when userId is null — was a collection scan
messageSchema.index({ sessionId: 1, createdAt: -1 });        // session replay / turn counter fallback
messageSchema.index({ 'context.gapTier': 1 });               // re-engagement analysis
messageSchema.index({ 'style.register': 1 });                // training set filtering by register
messageSchema.index({ 'modality.input': 1 });                // voice vs text analysis
messageSchema.index({ 'emotion.top': 1 });                   // emotion-based training splits
messageSchema.index({ 'training.include': 1, 'training.quality': -1 }); // export best training data

export const Message = mongoose.model('Message', messageSchema);
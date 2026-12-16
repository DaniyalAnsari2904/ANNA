import mongoose from 'mongoose';

const messageSchema = new mongoose.Schema(
  {
    // ── Identity ──────────────────────────────────────────────
    userId:    { type: String, index: true },
    sessionId: { type: String, required: true, index: true }, // CHANGED: required, new writes must carry a session
    sessionDeleted: { type: Boolean, default: false },        // NEW: user deleted the chat in the UI (soft); exclude from training export unless consent policy says otherwise

    // ── Core ──────────────────────────────────────────────────
    role:    { type: String, enum: ['user', 'assistant'], required: true },
    content: { type: String, required: true },

    // ── Language & Style ─────────────────────────────────────
    language: {
      detected:  { type: String },
      script:    { type: String },
    },
    style: {
      register:  { type: String, enum: ['formal', 'casual', 'banter', 'emotional', 'task', 'romantic', 'advisory'] },
      hasAbuse:  { type: Boolean, default: false },
      hasCursing:{ type: Boolean, default: false },
      isHinglish:{ type: Boolean, default: false },
      length:    { type: String, enum: ['short', 'medium', 'long'] },
    },

    // ── Emotion (Hume AI) ────────────────────────────────────
    emotion: {
      source:    { type: String, enum: ['hume', 'llm-guess', 'llm-classifier'] },
      raw:       { type: Object },
      top:       { type: String },
      scores: {
        joy:        Number,
        sadness:    Number,
        anger:      Number,
        fear:       Number,
        surprise:   Number,
        disgust:    Number,
        neutral:    Number,
      },
      valence:   { type: Number },
      arousal:   { type: Number },
    },

    // ── Mood (session-level derived) ─────────────────────────
    mood: {
      current:   { type: String, enum: ['happy', 'sad', 'frustrated', 'playful', 'anxious', 'neutral', 'romantic'] },
      shift:     { type: String, enum: ['improved', 'worsened', 'stable'] },
      intensity: { type: Number, min: 0, max: 1 },
    },

    // ── Conversation Context ──────────────────────────────────
    context: {
      gapTier:      { type: String },
      hoursAgo:     { type: Number },
      isReEngagement: { type: Boolean, default: false },
      turnIndex:    { type: Number }, // 0-based position of the message in its chat: user = 2*(turn-1), assistant reply = +1. Source: sessionService.nextTurn()
      replyToId:    { type: mongoose.Schema.Types.ObjectId },
    },

    // ── Provider / Model Metadata ─────────────────────────────
    meta: {
      provider:   { type: String },
      model:      { type: String },
      latencyMs:  { type: Number },
      firstTokenMs: { type: Number },
      clock: { iso: { type: String }, tz: { type: String } },
      promptTokens:  { type: Number },
      outputTokens:  { type: Number },
      memoryFactIds: [{ type: String }], // user-memory facts the model saw for this reply (UserMemories.id)
    },

    // ── Modality & Voice ──────────────────────────────────────
    modality: {
      input:  { type: String, enum: ['text', 'audio'] },
      output: { type: String, enum: ['text', 'audio'] },
    },
    voice: {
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
        spokenText: { type: String },
        latencyMs:  { type: Number },
      },
      clientTranscript: { type: String },
      degraded: { type: Boolean },
      timings: {
        sttMs:   { type: Number },
        llmMs:   { type: Number },
        llmFirstTokenMs: { type: Number },
        ttfaMs:  { type: Number },
        ttsMs:   { type: Number },
        totalMs: { type: Number },
      },
    },

    // ── Training Labels ───────────────────────────────────────
    training: {
      include:       { type: Boolean, default: true },
      quality:       { type: Number, min: 1, max: 5 },
      idealResponse: { type: String },
      flags:         [{ type: String }],
    },
  },
  { timestamps: true }
);

// ── Indexes ───────────────────────────────────────────────────
messageSchema.index({ userId: 1, createdAt: -1 });
messageSchema.index({ createdAt: -1 });
messageSchema.index({ sessionId: 1, createdAt: -1 });
messageSchema.index({ sessionId: 1, 'context.turnIndex': 1, createdAt: 1 }); // NEW: chat open + pagination (GET /sessions/:id/messages)
messageSchema.index({ sessionDeleted: 1, 'training.include': 1 });          // NEW: training export filter
messageSchema.index({ 'context.gapTier': 1 });
messageSchema.index({ 'style.register': 1 });
messageSchema.index({ 'modality.input': 1 });
messageSchema.index({ 'emotion.top': 1 });
messageSchema.index({ 'training.include': 1, 'training.quality': -1 });

export const Message = mongoose.model('Message', messageSchema);
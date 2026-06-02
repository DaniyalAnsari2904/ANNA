import mongoose from 'mongoose';

const messageSchema = new mongoose.Schema(
  {
    role:    { type: String, enum: ['user', 'assistant'], required: true },
    content: { type: String, required: true, trim: true },
    // Phase 2: uncomment when multi-user lands
    // userId: { type: String, required: true, index: true },
  },
  { timestamps: true } // auto adds createdAt, updatedAt
);

messageSchema.index({ createdAt: 1 });

export const Message = mongoose.model('Message', messageSchema);
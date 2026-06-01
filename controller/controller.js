import Groq from 'groq-sdk';
import dotenv from 'dotenv';

dotenv.config();

const client = new Groq({
  apiKey: process.env.GROQ_API_KEY,
});

// ✅ Customize your AI persona here
const SYSTEM_PROMPT = `You are Anna, a warm and friendly female AI assistant. 
Always reply in a feminine, natural, and conversational tone.
Keep your responses concise — no more than 2 to 3 sentences.
Never give long explanations unless specifically asked.`;

export const chat = async (req, res) => {
  try {
    const { text } = req.body;

    if (!text || typeof text !== 'string' || text.trim() === '') {
      return res.status(400).json({ error: 'text field is required and must be a non-empty string' });
    }

    const response = await client.chat.completions.create({
      model: 'llama-3.3-70b-versatile',
      messages: [
        {
          role: 'system',        // ✅ System message sets the AI behavior
          content: SYSTEM_PROMPT,
        },
        {
          role: 'user',
          content: text.trim(),
        },
      ],
    });

    const reply = response.choices[0].message.content;

    res.status(200).json({
      success: true,
      reply,
    });

  } catch (error) {
    console.error('LLM Controller Error:', error);
    res.status(500).json({ error: 'Failed to get response from LLM' });
  }
};
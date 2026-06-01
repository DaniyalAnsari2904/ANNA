import Groq from 'groq-sdk';
import dotenv from 'dotenv';

dotenv.config();

const client = new Groq({
  apiKey: process.env.GROQ_API_KEY, // make sure this is in your .env file
});

export const chat = async (req, res) => {
  try {
    const { text } = req.body;

    // Validate input
    if (!text || typeof text !== 'string' || text.trim() === '') {
      return res.status(400).json({ error: 'text field is required and must be a non-empty string' });
    }

    // Send text to Groq and get a response
    const response = await client.chat.completions.create({
      model: 'llama-3.3-70b-versatile', // fast & capable groq model
      messages: [
        {
          role: 'user',
          content: text.trim(),
        },
      ],
    });

    // Extract the reply text from the response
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
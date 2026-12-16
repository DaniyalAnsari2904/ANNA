import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { annaVoice } from '../utils/annaVoice.js';
import { legacySession } from '../services/legacySessions.js';
import { buildReEngagementContext } from '../context/reEngagementContext.js';

test('Anna speaks in feminine Hindi and addresses the listener respectfully', () => {
  assert.equal(annaVoice('Main kar raha hoon. Bata, tu kaise hai?'), 'Main kar rahi hoon. Batao, tum kaise ho?');
  assert.equal(annaVoice('Samajh gaya. Main tujhe bataunga.'), 'Samajh gayi. Main tumhe bataungi.');
  assert.equal(annaVoice('मैं कर सकता हूँ। बता, तेरा नाम क्या है?'), 'मैं कर सकती हूँ। बताओ, तुम्हारा नाम क्या है?');
  assert.equal(annaVoice('Main samajh gaya.'), 'Main samajh gayi.');
  assert.equal(annaVoice('मैं करूँगा।'), 'मैं करूँगी।');
  assert.equal(annaVoice('Main bata rahi hoon.'), 'Main bata rahi hoon.');
  assert.equal(annaVoice('Usne kaha "tu kya kar raha hai?"'), 'Usne kaha "tu kya kar raha hai?"');
  assert.equal(annaVoice('Et tu, Brute?'), 'Et tu, Brute?');
});

test('greetings never demand attention after a pause', () => {
  for (const tier of ['first_time','recent','few_hours','day'])
    assert.equal(buildReEngagementContext({ tier }), null);
  for (const tier of ['days','week','long'])
    assert.doesNotMatch(buildReEngagementContext({ tier }).content, /missed|worried|quiet without|waiting/i);
});

test('legacy indexing accepts ordered pairs with gaps and rejects ambiguous history', () => {
  const base = { sessionId: randomUUID(), userId: randomUUID(), createdAt: new Date(), content: 'Hello' };
  const rows = [0,1,4,5].map(turnIndex => ({ ...base, role: turnIndex % 2 ? 'assistant' : 'user', context: { turnIndex } }));
  assert.equal(legacySession(rows).turns, 3);
  assert.equal(legacySession(rows.slice(1)), null);
  for (const change of [{ userId: null }, { userId: randomUUID() }, { sessionDeleted: true },
    { context: { turnIndex: 0 } }, { role: 'user' }, { createdAt: null }]) {
    assert.equal(legacySession([rows[0], { ...rows[1], ...change }]), null);
  }
});

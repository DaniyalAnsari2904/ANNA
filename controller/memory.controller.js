import { z } from 'zod';
import * as memory from '../services/userMemory.service.js';
import { AppError } from '../utils/errors.js';
import { normId } from '../utils/ids.js';

/*
 * ANNA's memory of the signed-in user (routes/memory.route.js, mounted at /api/memory).
 *   GET    /           -> { enabled, max, facts: [...] }
 *   POST   /           { text, category? }  remember something by hand
 *   PATCH  /:id        { text, category? }  correct a fact (it becomes the user's own: never auto-overwritten)
 *   DELETE /:id        forget one fact
 *   DELETE /           forget everything
 *   PUT    /settings   { enabled }          switch memory on/off (off = nothing used, nothing learned)
 */
const category = z.enum(['identity', 'preference', 'people', 'work', 'interest', 'routine', 'other']).optional();
const factSchema = z.object({ text: z.string().trim().min(3).max(400), category });
const settingsSchema = z.object({ enabled: z.boolean() });

const idParam = (req) => {
  const id = normId(req.params.id);
  if (!id) throw new AppError(400, 'INVALID_ID', 'Invalid memory id');
  return id;
};

export const list = async (req, res) => res.json(await memory.listFacts(req.auth.sub));

export const add = async (req, res) =>
  res.status(201).json(await memory.addFact(req.auth.sub, factSchema.parse(req.body)));

export const edit = async (req, res) =>
  res.json(await memory.editFact(req.auth.sub, idParam(req), factSchema.parse(req.body)));

export const remove = async (req, res) => {
  await memory.removeFact(req.auth.sub, idParam(req));
  res.status(204).end();
};

export const clear = async (req, res) => {
  await memory.clearAll(req.auth.sub);
  res.status(204).end();
};

export const setEnabled = async (req, res) => {
  const { enabled } = settingsSchema.parse(req.body);
  await memory.setEnabled(req.auth.sub, enabled);
  res.json({ enabled });
};

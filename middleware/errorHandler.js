import { AppError } from '../utils/errors.js';
import logger from '../utils/logger.js';

// eslint-disable-next-line no-unused-vars
export const errorHandler = (err, req, res, _next) => {
  if (err instanceof AppError) return res.status(err.status).json({ code: err.code, message: err.message });
  if (err?.name === 'ZodError') {
    return res.status(400).json({
      code: 'VALIDATION',
      issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  logger.error('[http] Unhandled error', { message: err.message, stack: err.stack, path: req.path });
  res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong' });
};
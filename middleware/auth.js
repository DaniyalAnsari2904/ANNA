import { verifyAccess } from '../utils/jwt.js';
import { AppError } from '../utils/errors.js';

export const requireAuth = (req, _res, next) => {
  const h = req.headers.authorization ?? '';
  if (!h.startsWith('Bearer ')) return next(new AppError(401, 'NO_TOKEN', 'Missing token'));
  try {
    req.auth = verifyAccess(h.slice(7));
    next();
  } catch {
    next(new AppError(401, 'BAD_TOKEN', 'Invalid or expired token'));
  }
};

export const requireAdmin = (req, _res, next) =>
  req.auth?.role === 'admin' ? next() : next(new AppError(403, 'FORBIDDEN', 'Admin only'));
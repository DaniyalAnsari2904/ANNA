import multer from 'multer';

const MAX_FILE_BYTES = Number(process.env.BIOMETRIC_MAX_FILE_BYTES ?? 8 * 1024 * 1024);

const multipart = multer({
  storage: multer.memoryStorage(),          // biometric samples never touch disk
  limits: { files: 5, fileSize: MAX_FILE_BYTES, fields: 5 },
});

/** Wraps multer so its errors become the same JSON shape as every other API error. */
export function uploadField(field) {
  const handler = multipart.array(field, 5);
  return (req, res, next) => handler(req, res, (err) => {
    if (!err) return next();
    const tooBig = err.code === 'LIMIT_FILE_SIZE';
    res.status(tooBig ? 413 : 400).json({
      code: tooBig ? 'FILE_TOO_LARGE' : 'BAD_UPLOAD',
      message: tooBig ? 'File too large' : `Invalid upload (expected field "${field}")`,
    });
  });
}
import winston from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';

const { combine, timestamp, printf, colorize, errors } = winston.format;

// ─── Format ───────────────────────────────────────────────────────────────────

const logFormat = printf(({ level, message, timestamp, stack, ...meta }) => {
  const base = `${timestamp} [${level}]: ${stack || message}`;
  const extras = Object.keys(meta).length ? ` | ${JSON.stringify(meta)}` : '';
  return base + extras;
});

// ─── Transports ───────────────────────────────────────────────────────────────

const fileTransport = (level) =>
  new DailyRotateFile({
    level,
    dirname:       'logs',
    filename:      `${level}-%DATE%.log`,
    datePattern:   'YYYY-MM-DD',
    zippedArchive: true,
    maxSize:       '20m',
    maxFiles:      '14d',         // keep 14 days of logs
    format: combine(timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }), errors({ stack: true }), logFormat),
  });

// ─── Logger ───────────────────────────────────────────────────────────────────

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  transports: [
    fileTransport('info'),
    fileTransport('error'),
  ],
});

// Console output in dev only
if (process.env.NODE_ENV !== 'production') {
  logger.add(
    new winston.transports.Console({
      format: combine(
        colorize(),
        timestamp({ format: 'HH:mm:ss' }),
        errors({ stack: true }),
        logFormat
      ),
    })
  );
}

export default logger;
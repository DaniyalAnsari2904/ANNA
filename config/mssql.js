import sql from 'mssql';
import logger from '../utils/logger.js';

let pool;

export const connectMssql = async () => {
  if (pool) return pool;
  const p = new sql.ConnectionPool({
    server: process.env.MSSQL_HOST,
    port: Number(process.env.MSSQL_PORT ?? 1433),
    user: process.env.MSSQL_USER,
    password: process.env.MSSQL_PASSWORD,
    database: process.env.MSSQL_DATABASE,
    options: {
      encrypt: process.env.MSSQL_ENCRYPT !== 'false',
      trustServerCertificate: process.env.MSSQL_TRUST_CERT === 'true',
    },
    pool: { max: 10, min: 0, idleTimeoutMillis: 30_000 },
  });
  p.on('error', (err) => logger.error('[mssql] Pool error', { message: err.message }));
  pool = await p.connect();
  logger.info('[mssql] Connected');
  return pool;
};

export const getPool = () => {
  if (!pool) throw new Error('MSSQL not connected');
  return pool;
};

export { sql };
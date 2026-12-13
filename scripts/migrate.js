import 'dotenv/config';
import fs from 'fs';
import { connectMssql } from '../config/mssql.js';

const pool = await connectMssql();
await pool.request().batch(
  `IF OBJECT_ID('SchemaMigrations') IS NULL
   CREATE TABLE SchemaMigrations(name NVARCHAR(200) PRIMARY KEY, applied_at DATETIME2 DEFAULT SYSUTCDATETIME())`
);
const dir = new URL('../db/', import.meta.url);
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
  const done = await pool.request().input('n', f).query('SELECT 1 FROM SchemaMigrations WHERE name=@n');
  if (done.recordset.length) continue;
  await pool.request().batch(fs.readFileSync(new URL(f, dir), 'utf8'));
  await pool.request().input('n', f).query('INSERT INTO SchemaMigrations(name) VALUES(@n)');
  console.log('applied', f);
}
console.log('migrations up to date');
process.exit(0);
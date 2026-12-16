import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import sqlServer from 'mssql';

export const db = new DatabaseSync(':memory:');
export const executed = [];
db.function('uuid', () => randomUUID());
const stamp = "strftime('%Y-%m-%dT%H:%M:%f','now')";
const id = 'TEXT PRIMARY KEY DEFAULT (uuid())';
const date = 'TEXT DEFAULT (' + stamp + ')';
db.exec(`CREATE TABLE Households(id ${id});
  CREATE TABLE Users(id ${id}, household_id, email UNIQUE, password_hash, google_sub, role, full_name, language, status DEFAULT 'active');
  CREATE TABLE RefreshTokens(user_id,token_hash,expires_at,revoked_at,device_id,pair_hash UNIQUE,pair_expires_at);
  CREATE TABLE BiometricConsents(user_id PRIMARY KEY, version, granted_at);
  CREATE TABLE BiometricTemplates(user_id, modality, model_name, model_version, dim, key_id, template_enc,
    consistency_min, samples_used, updated_at, consent_version, PRIMARY KEY(user_id, modality));`);
db.exec(`
  CREATE TABLE chat_sessions(id TEXT PRIMARY KEY, user_id, title, title_source DEFAULT 'pending', channel,
    device_id, turn_count INTEGER DEFAULT 0, created_at ${date}, last_message_at ${date}, deleted_at);
  CREATE TABLE UserMemories(id TEXT PRIMARY KEY,user_id,fact_key,fact_text,text_hash,category,source,
    session_id,created_at ${date},updated_at ${date}, UNIQUE(user_id,text_hash), UNIQUE(user_id,fact_key));
  CREATE TABLE UserMemorySettings(user_id PRIMARY KEY,enabled,updated_at ${date});
`);

// Apply the post-003 schema change when booting the app.
export function resetDb() {
  for (const table of ['BiometricConsents','BiometricTemplates','Households','Users','RefreshTokens','chat_sessions','UserMemories','UserMemorySettings'])
    db.exec('DELETE FROM '+table);
  if (!db.prepare('PRAGMA table_info(chat_sessions)').all().some(c=>c.name==='reserved_turn'))
    db.exec('ALTER TABLE chat_sessions ADD reserved_turn INTEGER DEFAULT 0');
}

class Request {
  params = {};
  input(name, type, value) {
    this.params[name] = value instanceof Date ? value.toISOString().slice(0,23) : value ?? null;
    return this;
  }
  async query(query) {
    executed.push(query);
    const output = query.match(/OUTPUT inserted\.([\w*]+(?:, inserted\.\w+)*)/i);
    const limit = query.match(/TOP \((@?\w+)\)/i);
    let q = query.replaceAll('dbo.', '').replace(output?.[0] ?? '', '').replace(/TOP \(@?\w+\)/i,'')
      .replaceAll('DATEADD(second, -@idle, SYSUTCDATETIME())', "strftime('%Y-%m-%dT%H:%M:%f','now','-'||@idle||' seconds')")
      .replaceAll('DATEADD(day, @days, SYSUTCDATETIME())', "strftime('%Y-%m-%dT%H:%M:%f','now',@days||' days')")
      .replaceAll('SYSUTCDATETIME()',stamp)
      .replaceAll('CHARINDEX(@search, title)', 'instr(lower(title), lower(@search))');
    if (limit) q += ' LIMIT '+limit[1];
    if (output) q += ' RETURNING '+output[1].replaceAll('inserted.', '');
    try {
      const stmt = db.prepare(q);
      if (output || /^\s*SELECT/i.test(q)) {
        const recordset = stmt.all(this.params);
        // SQL Server returns UTC Date objects for DATETIME2.
        for (const row of recordset) {
          for (const key of ['created_at', 'updated_at', 'last_message_at'])
            if (row[key]) row[key] = new Date(row[key] + 'Z');
        }
        return { recordset, rowsAffected:[recordset.length] };
      }
      return { recordset: [], rowsAffected:[stmt.run(this.params).changes] };
    } catch (err) {
      if (/UNIQUE constraint/.test(err.message)) err.number = 2627;
      throw err;
    }
  }
}
class Transaction {
  async begin() { db.exec('BEGIN'); }
  async commit() { db.exec('COMMIT'); }
  async rollback() { db.exec('ROLLBACK'); }
}
const getPool = () => ({ request: () => new Request() });
export const fakeMssqlModule = { namedExports: {
  sql: { ...sqlServer, Request, Transaction }, getPool, connectMssql: async () => getPool(),
} };

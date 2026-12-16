// Run: npm test
// Guards the MSSQL migrations without needing SQL Server:
//  - migrate.js applies files in alphabetical order, so numeric prefixes must be unique and tables must
//    be created after the tables they reference (the old 001_chat_sessions.sql ran BEFORE 001_init.sql)
//  - the columns each migration creates must match the schema the repositories are tested against
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const dir = new URL('../db/', import.meta.url);
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
const sqlOf = (f) => fs.readFileSync(new URL(f, dir), 'utf8');

test('migration files: unique numeric prefixes, applied in dependency order', () => {
  const prefixes = files.map((f) => f.split('_')[0]);
  assert.equal(new Set(prefixes).size, prefixes.length, `duplicate prefix in ${files.join(', ')}`);

  const created = new Map(); // table (lowercase) -> index of the file that creates it
  files.forEach((f, i) => {
    for (const m of sqlOf(f).matchAll(/CREATE TABLE\s+(?:dbo\.)?(\w+)/gi)) {
      if (!created.has(m[1].toLowerCase())) created.set(m[1].toLowerCase(), i);
    }
  });
  files.forEach((f, i) => {
    for (const m of sqlOf(f).matchAll(/REFERENCES\s+(?:dbo\.)?(\w+)/gi)) {
      const at = created.get(m[1].toLowerCase());
      assert.ok(at !== undefined && at <= i, `${f} references ${m[1]}, which is created ${at === undefined ? 'nowhere' : `later (${files[at]})`}`);
    }
  });
});

test('003/004 are idempotent (safe if an earlier copy of the table already exists)', () => {
  for (const f of ['003_chat_sessions.sql', '004_user_memory.sql']) {
    const text = sqlOf(f);
    for (const m of text.matchAll(/CREATE TABLE\s+dbo\.(\w+)/g)) {
      assert.match(text, new RegExp(`OBJECT_ID\\('dbo\\.${m[1]}'`), `${f}: ${m[1]} not guarded`);
    }
    for (const m of text.matchAll(/CREATE (?:UNIQUE )?INDEX\s+(\w+)/g)) {
      assert.match(text, new RegExp(`name = '${m[1]}'`), `${f}: index ${m[1]} not guarded`);
    }
  }
});

test('migration columns match the schema the repositories are tested against', async () => {
  const { db } = await import('./helpers/fakeMssql.mjs');
  const columnsOf = (text, table) => {
    const body = text.match(new RegExp(`CREATE TABLE dbo\\.${table} \\(([\\s\\S]*?)\\n\\);`))?.[1];
    assert.ok(body, `table ${table} not found in migrations`);
    return body.split('\n').map((l) => l.trim())
      .filter((l) => l && !l.startsWith('--') && !/^(CONSTRAINT|PRIMARY|FOREIGN|CHECK|UNIQUE)\b/i.test(l))
      .map((l) => l.split(/\s+/)[0])
      .filter((w) => /^[a-z_]+$/.test(w));
  };
  const all = sqlOf('003_chat_sessions.sql') + sqlOf('004_user_memory.sql');
  for (const t of ['chat_sessions', 'UserMemories', 'UserMemorySettings']) {
    const fromSql = columnsOf(all, t).sort();
    const fromDb = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name).sort();
    assert.deepEqual(fromSql, fromDb, `${t}: migration and test schema differ`);
  }
});

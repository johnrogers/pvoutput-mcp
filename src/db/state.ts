import { createHmac, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { immediate, openDb } from './open.js';

export const STATE_DB_FILE = 'state.sqlite';

const MIGRATIONS = [
  `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE budget (
     key_id TEXT PRIMARY KEY,
     window_reset_s INTEGER,
     window_known INTEGER NOT NULL,
     remaining INTEGER NOT NULL,
     limit_ INTEGER NOT NULL,
     stat_used INTEGER NOT NULL,
     blocked_until_s INTEGER NOT NULL,
     stat_blocked_until_s INTEGER NOT NULL
   );
   CREATE TABLE systems (system_id TEXT PRIMARY KEY, tz_override TEXT, added_at_ms INTEGER NOT NULL);`,
];

export function openStateDb(path: string): DatabaseSync {
  return openDb(path, MIGRATIONS);
}

export function getOrCreateSalt(db: DatabaseSync): string {
  return immediate(db, () => {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'salt'").get() as { value: string } | undefined;
    if (row) return row.value;
    const salt = randomBytes(32).toString('hex');
    db.prepare("INSERT INTO meta (key, value) VALUES ('salt', ?)").run(salt);
    return salt;
  });
}

export function keyId(db: DatabaseSync, apiKey: string): string {
  return createHmac('sha256', getOrCreateSalt(db)).update(apiKey).digest('hex');
}

export interface SystemRecord {
  systemId: string;
  tzOverride: string | null;
  addedAtMs: number;
}

export function saveSystem(db: DatabaseSync, rec: SystemRecord): void {
  db.prepare(
    `INSERT INTO systems (system_id, tz_override, added_at_ms) VALUES (?, ?, ?)
     ON CONFLICT (system_id) DO UPDATE SET tz_override = excluded.tz_override`,
  ).run(rec.systemId, rec.tzOverride, rec.addedAtMs);
}

export function listSystems(db: DatabaseSync): SystemRecord[] {
  const rows = db.prepare('SELECT system_id, tz_override, added_at_ms FROM systems ORDER BY added_at_ms, system_id').all() as {
    system_id: string;
    tz_override: string | null;
    added_at_ms: number;
  }[];
  return rows.map((r) => ({ systemId: r.system_id, tzOverride: r.tz_override, addedAtMs: Number(r.added_at_ms) }));
}

export function removeSystem(db: DatabaseSync, systemId: string): void {
  db.prepare('DELETE FROM systems WHERE system_id = ?').run(systemId);
}

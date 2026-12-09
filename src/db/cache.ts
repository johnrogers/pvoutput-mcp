import type { DatabaseSync } from 'node:sqlite';
import { openDb } from './open.js';

export const CACHE_DB_FILE = 'cache.sqlite';

const MIGRATIONS = [
  `CREATE TABLE days (
     key_id TEXT NOT NULL, system_id TEXT NOT NULL, date TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('output', 'absent')), json TEXT, fetched_at_ms INTEGER NOT NULL,
     PRIMARY KEY (key_id, system_id, date)
   );
   CREATE TABLE periods (
     key_id TEXT NOT NULL, system_id TEXT NOT NULL, grouping TEXT NOT NULL, period TEXT NOT NULL,
     json TEXT NOT NULL, fetched_at_ms INTEGER NOT NULL,
     PRIMARY KEY (key_id, system_id, grouping, period)
   );
   CREATE TABLE period_coverage (
     key_id TEXT NOT NULL, system_id TEXT NOT NULL, grouping TEXT NOT NULL,
     from_period TEXT, to_period TEXT NOT NULL, start_reached INTEGER NOT NULL, top_fetched_at_ms INTEGER NOT NULL,
     PRIMARY KEY (key_id, system_id, grouping)
   );
   CREATE TABLE period_ranges (
     key_id TEXT NOT NULL, system_id TEXT NOT NULL, grouping TEXT NOT NULL, from_date TEXT NOT NULL, to_date TEXT NOT NULL,
     json TEXT NOT NULL, fetched_at_ms INTEGER NOT NULL,
     PRIMARY KEY (key_id, system_id, grouping, from_date, to_date)
   );
   CREATE TABLE readings (
     key_id TEXT NOT NULL, system_id TEXT NOT NULL, date TEXT NOT NULL, time TEXT NOT NULL, json TEXT NOT NULL,
     PRIMARY KEY (key_id, system_id, date, time)
   );
   CREATE TABLE reading_days (
     key_id TEXT NOT NULL, system_id TEXT NOT NULL, date TEXT NOT NULL, fetched_at_ms INTEGER NOT NULL,
     PRIMARY KEY (key_id, system_id, date)
   );
   CREATE TABLE statistics (
     key_id TEXT NOT NULL, system_id TEXT NOT NULL, from_date TEXT NOT NULL, to_date TEXT NOT NULL,
     json TEXT NOT NULL, fetched_at_ms INTEGER NOT NULL,
     PRIMARY KEY (key_id, system_id, from_date, to_date)
   );
   CREATE TABLE system_info (
     key_id TEXT NOT NULL, system_id TEXT NOT NULL, json TEXT NOT NULL, fetched_at_ms INTEGER NOT NULL,
     PRIMARY KEY (key_id, system_id)
   );`,
];

export function openCacheDb(path: string): DatabaseSync {
  return openDb(path, MIGRATIONS);
}

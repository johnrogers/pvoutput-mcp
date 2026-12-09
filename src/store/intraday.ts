import { immediate } from '../db/open.js';
import { parseStatusReadings, type StatusReading } from '../parse/status.js';
import { addDays, assertDate, toApiDate, todayIn, wasSettledWhenFetched } from '../time.js';
import { fetchOnce, HOUR_MS, MINUTE_MS, type StoreContext } from './context.js';
import { type Meta, MetaBuilder } from './meta.js';

const MAX_READINGS = 288;
const LAST_SLOT = '23:55';

function isFresh(date: string, today: string, nowMs: number, fetchedAtMs: number, tz: string): boolean {
  const ageMs = nowMs - fetchedAtMs;
  if (date === today) return ageMs <= 5 * MINUTE_MS;
  if (date >= addDays(today, -3) || !wasSettledWhenFetched(date, tz, fetchedAtMs)) return ageMs <= HOUR_MS;
  return true;
}

export async function getIntraday(
  ctx: StoreContext,
  date?: string,
  opts: { refresh?: boolean } = {},
): Promise<{ readings: StatusReading[]; meta: Meta }> {
  const meta = new MetaBuilder(ctx);
  const today = todayIn(ctx.tz, ctx.clock);
  const day = date ?? today;
  assertDate(day);
  if (day > today) {
    meta.warn(`${day} is after today (${today}) and has no data yet`);
    return { readings: [], meta: meta.build({ from: day, to: day }) };
  }
  const dayRow = ctx.cache.prepare('SELECT fetched_at_ms FROM reading_days WHERE key_id = ? AND system_id = ? AND date = ?');
  const loadDay = () => dayRow.get(ctx.keyId, ctx.systemId, day) as { fetched_at_ms: number } | undefined;
  const before = loadDay();

  if (opts.refresh || !before || !isFresh(day, today, ctx.clock(), Number(before.fetched_at_ms), ctx.tz)) {
    const outcome = await fetchOnce(
      ctx,
      'getstatus',
      { d: toApiDate(day), h: '1', limit: String(MAX_READINGS), asc: '1' },
      parseStatusReadings,
    );
    if (outcome.kind === 'failed') {
      meta.failed(outcome);
      if (before) meta.stale();
      else meta.missing({ from: day, to: day });
    } else {
      const readings = outcome.kind === 'ok' ? outcome.value.filter((r) => r.date === day) : [];
      immediate(ctx.cache, () => {
        // An empty or no-data reply never removes stored readings.
        if (readings.length > 0) {
          ctx.cache.prepare('DELETE FROM readings WHERE key_id = ? AND system_id = ? AND date = ?').run(ctx.keyId, ctx.systemId, day);
          const insert = ctx.cache.prepare('INSERT OR REPLACE INTO readings (key_id, system_id, date, time, json) VALUES (?, ?, ?, ?, ?)');
          for (const r of readings) insert.run(ctx.keyId, ctx.systemId, day, r.time, JSON.stringify(r));
        }
        ctx.cache
          .prepare(
            `INSERT INTO reading_days (key_id, system_id, date, fetched_at_ms) VALUES (?, ?, ?, ?)
             ON CONFLICT (key_id, system_id, date) DO UPDATE SET fetched_at_ms = excluded.fetched_at_ms`,
          )
          .run(ctx.keyId, ctx.systemId, day, outcome.sentAtMs);
      });
    }
  }

  const after = loadDay();
  if (after) meta.saw(Number(after.fetched_at_ms));
  const rows = ctx.cache
    .prepare('SELECT json FROM readings WHERE key_id = ? AND system_id = ? AND date = ? ORDER BY time')
    .all(ctx.keyId, ctx.systemId, day) as { json: string }[];
  const readings = rows.map((r) => JSON.parse(r.json) as StatusReading);
  // 288 readings ending at 23:55 is a whole 5-minute day; ending earlier means the cap cut it short.
  if (readings.length >= MAX_READINGS && readings.at(-1)!.time < LAST_SLOT) {
    meta.incomplete(`PVOutput returns at most ${MAX_READINGS} readings a day; later readings may be missing`);
  }
  return { readings, meta: meta.build({ from: day, to: day }) };
}

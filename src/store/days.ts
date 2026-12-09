import { immediate } from '../db/open.js';
import { type DayOutput, parseDayOutputs } from '../parse/output.js';
import { addDays, assertDate, daysBetween, eachDate, toApiDate, todayIn, wasSettledWhenFetched } from '../time.js';
import { DAY_MS, fetchOnce, HOUR_MS, type StoreContext } from './context.js';
import { contiguousRanges, type Meta, MetaBuilder } from './meta.js';

// Below every account's record cap, so a response can't be truncated.
const WINDOW_DAYS = 50;
const MAX_REFRESH_DAYS = 366;
const PROVISIONAL_DAYS = 3;
const RECENT_ABSENT_DAYS = 30;

interface DayRow {
  status: 'output' | 'absent';
  json: string | null;
  fetchedAtMs: number;
}

function loadDays(ctx: StoreContext, from: string, to: string): Map<string, DayRow> {
  const rows = ctx.cache
    .prepare('SELECT date, status, json, fetched_at_ms FROM days WHERE key_id = ? AND system_id = ? AND date BETWEEN ? AND ?')
    .all(ctx.keyId, ctx.systemId, from, to) as { date: string; status: 'output' | 'absent'; json: string | null; fetched_at_ms: number }[];
  return new Map(rows.map((r) => [r.date, { status: r.status, json: r.json, fetchedAtMs: Number(r.fetched_at_ms) }]));
}

function isDue(row: DayRow | undefined, date: string, today: string, nowMs: number, tz: string): boolean {
  if (row === undefined) return true;
  const age = nowMs - row.fetchedAtMs;
  if (date >= addDays(today, -PROVISIONAL_DAYS) || !wasSettledWhenFetched(date, tz, row.fetchedAtMs)) return age > HOUR_MS;
  // Catches an uploader that comes back and backfills recent days.
  if (row.status === 'absent' && date >= addDays(today, -RECENT_ABSENT_DAYS)) return age > DAY_MS;
  return age > 30 * DAY_MS;
}

function planWindows(due: string[]): { from: string; to: string }[] {
  const windows: { from: string; to: string }[] = [];
  let i = 0;
  while (i < due.length) {
    const from = due[i]!;
    const last = addDays(from, WINDOW_DAYS - 1);
    let to = from;
    while (i < due.length && due[i]! <= last) to = due[i++]!;
    windows.push({ from, to });
  }
  return windows;
}

function writeWindow(ctx: StoreContext, from: string, to: string, returned: DayOutput[], sentAtMs: number): void {
  const byDate = new Map(returned.map((d) => [d.date, d]));
  const upsert = ctx.cache.prepare(
    `INSERT INTO days (key_id, system_id, date, status, json, fetched_at_ms) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (key_id, system_id, date) DO UPDATE SET status = excluded.status, json = excluded.json, fetched_at_ms = excluded.fetched_at_ms`,
  );
  immediate(ctx.cache, () => {
    for (const date of eachDate(from, to)) {
      const day = byDate.get(date);
      upsert.run(ctx.keyId, ctx.systemId, date, day ? 'output' : 'absent', day ? JSON.stringify(day) : null, sentAtMs);
    }
  });
}

export async function getDays(
  ctx: StoreContext,
  from: string,
  to: string,
  opts: { refresh?: boolean } = {},
): Promise<{ days: DayOutput[]; meta: Meta }> {
  assertDate(from);
  assertDate(to);
  if (from > to) throw new RangeError('from must not be after to');
  if (opts.refresh && daysBetween(from, to) + 1 > MAX_REFRESH_DAYS) {
    throw new RangeError(`refresh is limited to ${MAX_REFRESH_DAYS} days`);
  }
  const meta = new MetaBuilder(ctx);
  const today = todayIn(ctx.tz, ctx.clock);
  const end = to > today ? today : to;
  if (to > today) meta.warn(`dates after today (${today}) have no data yet`);
  if (from > end) return { days: [], meta: meta.build({ from: null, to: null }) };

  const dates = eachDate(from, end);
  const before = loadDays(ctx, from, end);
  const nowMs = ctx.clock();
  const due = dates.filter((d) => opts.refresh || isDue(before.get(d), d, today, nowMs, ctx.tz));
  const refreshed = new Set<string>();
  for (const w of planWindows(due)) {
    const outcome = await fetchOnce(ctx, 'getoutput', { df: toApiDate(w.from), dt: toApiDate(w.to), limit: String(WINDOW_DAYS) }, parseDayOutputs);
    if (outcome.kind === 'failed') {
      meta.failed(outcome);
      break;
    }
    // An empty 200 is not a verified PVOutput reply, so it must not mark the window absent.
    if (outcome.kind === 'ok' && outcome.value.length === 0) {
      meta.failed({ kind: 'failed', retryAfterMs: null, message: 'PVOutput returned an empty reply; stored days were kept' });
      break;
    }
    const returned = outcome.kind === 'ok' ? outcome.value.filter((d) => d.date >= w.from && d.date <= w.to) : [];
    writeWindow(ctx, w.from, w.to, returned, outcome.sentAtMs);
    for (const d of eachDate(w.from, w.to)) refreshed.add(d);
  }

  const rows = loadDays(ctx, from, end);
  const missing = dates.filter((d) => !rows.has(d));
  for (const range of contiguousRanges(missing, (d) => addDays(d, 1))) meta.missing(range);
  if (due.some((d) => rows.has(d) && !refreshed.has(d))) meta.stale();
  const days: DayOutput[] = [];
  for (const d of dates) {
    const row = rows.get(d);
    if (!row) continue;
    meta.saw(row.fetchedAtMs);
    if (row.status === 'output' && row.json !== null) days.push(JSON.parse(row.json) as DayOutput);
  }
  return { days, meta: meta.build({ from, to: end }) };
}

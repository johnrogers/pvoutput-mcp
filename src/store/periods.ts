import { immediate } from '../db/open.js';
import { type PeriodOutput, parsePeriodOutputs } from '../parse/output.js';
import {
  addDays,
  assertDate,
  daysBetween,
  type Grouping,
  isSettledDay,
  isSettledPeriod,
  periodBounds,
  periodOf,
  previousPeriod,
  toApiDate,
  todayIn,
  wasSettledWhenFetched,
} from '../time.js';
import { DAY_MS, fetchOnce, HOUR_MS, type StoreContext } from './context.js';
import { type Meta, MetaBuilder, type PeriodCoverage } from './meta.js';

const PAGE = 50;
const UNSETTLED_MS = HOUR_MS;
const SETTLED_MS = 7 * DAY_MS;

interface CoverageRow {
  from: string | null;
  to: string;
  startReached: boolean;
  topFetchedAtMs: number;
}

interface StoredPeriod {
  record: PeriodOutput;
  fetchedAtMs: number;
}

type Result = { periods: PeriodOutput[]; meta: Meta };

const apiGrouping = (group: Grouping) => (group === 'month' ? 'm' : 'y');

function loadCoverage(ctx: StoreContext, group: Grouping): CoverageRow | null {
  const row = ctx.cache
    .prepare('SELECT from_period, to_period, start_reached, top_fetched_at_ms FROM period_coverage WHERE key_id = ? AND system_id = ? AND grouping = ?')
    .get(ctx.keyId, ctx.systemId, group) as
    | { from_period: string | null; to_period: string; start_reached: number; top_fetched_at_ms: number }
    | undefined;
  if (!row) return null;
  return { from: row.from_period, to: row.to_period, startReached: Number(row.start_reached) === 1, topFetchedAtMs: Number(row.top_fetched_at_ms) };
}

function loadPeriods(ctx: StoreContext, group: Grouping, fromP: string | null, toP: string): StoredPeriod[] {
  const rows = ctx.cache
    .prepare(
      'SELECT json, fetched_at_ms FROM periods WHERE key_id = ? AND system_id = ? AND grouping = ? AND period >= ? AND period <= ? ORDER BY period',
    )
    .all(ctx.keyId, ctx.systemId, group, fromP ?? '', toP) as { json: string; fetched_at_ms: number }[];
  return rows.map((r) => ({ record: JSON.parse(r.json) as PeriodOutput, fetchedAtMs: Number(r.fetched_at_ms) }));
}

function covers(cov: CoverageRow | null, fromP: string | null, toP: string): boolean {
  if (cov === null || toP > cov.to) return false;
  if (cov.startReached) return true;
  return fromP !== null && cov.from !== null && fromP >= cov.from;
}

function isStale(ctx: StoreContext, group: Grouping, cov: CoverageRow | null, fromP: string | null, toP: string, today: string): boolean {
  const nowMs = ctx.clock();
  // Unsettled periods are always on the newest page, which may hold no record for them yet.
  const unsettledFrom = periodOf(addDays(today, -3), group);
  if (cov === null) return toP >= unsettledFrom;
  const unsettledAtTopFetch = periodOf(addDays(todayIn(ctx.tz, () => cov.topFetchedAtMs), -3), group);
  if (toP >= unsettledAtTopFetch && nowMs - cov.topFetchedAtMs > UNSETTLED_MS) return true;
  return loadPeriods(ctx, group, fromP, toP).some(({ record, fetchedAtMs }) => {
    const settled = isSettledPeriod(record.period, ctx.tz, ctx.clock) && wasSettledWhenFetched(periodBounds(record.period).to, ctx.tz, fetchedAtMs);
    const limit = settled ? SETTLED_MS : UNSETTLED_MS;
    return nowMs - fetchedAtMs > limit;
  });
}

function writePage(
  ctx: StoreContext,
  group: Grouping,
  records: PeriodOutput[],
  upper: string,
  lower: string | null,
  sentAtMs: number,
  coverage: CoverageRow,
): void {
  immediate(ctx.cache, () => {
    ctx.cache
      .prepare('DELETE FROM periods WHERE key_id = ? AND system_id = ? AND grouping = ? AND period <= ? AND period >= ?')
      .run(ctx.keyId, ctx.systemId, group, upper, lower ?? '');
    const insert = ctx.cache.prepare('INSERT INTO periods (key_id, system_id, grouping, period, json, fetched_at_ms) VALUES (?, ?, ?, ?, ?, ?)');
    for (const r of records) insert.run(ctx.keyId, ctx.systemId, group, r.period, JSON.stringify(r), sentAtMs);
    ctx.cache
      .prepare(
        `INSERT INTO period_coverage (key_id, system_id, grouping, from_period, to_period, start_reached, top_fetched_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (key_id, system_id, grouping) DO UPDATE SET from_period = excluded.from_period, to_period = excluded.to_period,
           start_reached = excluded.start_reached, top_fetched_at_ms = excluded.top_fetched_at_ms`,
      )
      .run(ctx.keyId, ctx.systemId, group, coverage.from, coverage.to, coverage.startReached ? 1 : 0, coverage.topFetchedAtMs);
  });
}

async function fetchHistory(
  ctx: StoreContext,
  group: Grouping,
  fromP: string | null,
  toP: string,
  today: string,
  meta: MetaBuilder,
): Promise<void> {
  const old = loadCoverage(ctx, group);
  const currentP = periodOf(today, group);
  const extendOnly =
    old !== null && old.from !== null && !old.startReached && toP <= old.to && !isStale(ctx, group, old, old.from, toP, today);
  let upper = extendOnly ? previousPeriod(old.from!) : currentP;
  let dt: string | null = extendOnly ? toApiDate(addDays(periodBounds(old.from!).from, -1)) : null;
  let topFetchedAtMs = extendOnly ? old.topFetchedAtMs : null;

  for (;;) {
    const params: Record<string, string> = { a: apiGrouping(group), limit: String(PAGE) };
    if (dt !== null) params.dt = dt;
    const outcome = await fetchOnce(ctx, 'getoutput', params, parsePeriodOutputs);
    if (outcome.kind === 'failed') {
      meta.failed(outcome);
      return;
    }
    const raw = outcome.kind === 'ok' ? outcome.value : [];
    const records = raw.filter((r) => r.period <= upper);
    const startReached = raw.length < PAGE;
    if (!startReached && records.length === 0) {
      meta.warn('PVOutput returned grouped history outside the requested range');
      return;
    }
    const lower = startReached ? null : records.reduce((min, r) => (r.period < min ? r.period : min), records[0]!.period);
    topFetchedAtMs ??= outcome.sentAtMs;

    let coverage: CoverageRow;
    if (extendOnly) {
      coverage = { from: lower, to: old!.to, startReached, topFetchedAtMs };
    } else if (startReached) {
      coverage = { from: null, to: currentP, startReached: true, topFetchedAtMs };
    } else if (old !== null && old.to >= previousPeriod(lower!) && (old.startReached || (old.from !== null && old.from < lower!))) {
      coverage = { from: old.from, to: currentP, startReached: old.startReached, topFetchedAtMs };
    } else {
      coverage = { from: lower, to: currentP, startReached: false, topFetchedAtMs };
    }
    writePage(ctx, group, records, upper, lower, outcome.sentAtMs, coverage);
    if (startReached || (covers(coverage, fromP, toP) && !isStale(ctx, group, coverage, fromP, toP, today))) return;
    upper = previousPeriod(lower!);
    dt = toApiDate(addDays(periodBounds(lower!).from, -1));
  }
}

function periodCoverage(records: PeriodOutput[], from: string | null, to: string): PeriodCoverage[] {
  return records.map((r) => {
    const bounds = periodBounds(r.period);
    const start = from !== null && from > bounds.from ? from : bounds.from;
    const end = to < bounds.to ? to : bounds.to;
    return { period: r.period, days_in_period: daysBetween(start, end) + 1, days_with_output: r.outputs };
  });
}

async function getPartialRange(ctx: StoreContext, group: Grouping, from: string, to: string, meta: MetaBuilder): Promise<PeriodOutput[]> {
  const select = ctx.cache.prepare(
    'SELECT json, fetched_at_ms FROM period_ranges WHERE key_id = ? AND system_id = ? AND grouping = ? AND from_date = ? AND to_date = ?',
  );
  const load = () => select.get(ctx.keyId, ctx.systemId, group, from, to) as { json: string; fetched_at_ms: number } | undefined;
  const before = load();
  const settled = isSettledDay(to, ctx.tz, ctx.clock) && (!before || wasSettledWhenFetched(to, ctx.tz, Number(before.fetched_at_ms)));
  const limit = settled ? SETTLED_MS : UNSETTLED_MS;
  if (!before || ctx.clock() - Number(before.fetched_at_ms) > limit) {
    const outcome = await fetchOnce(
      ctx,
      'getoutput',
      { a: apiGrouping(group), df: toApiDate(from), dt: toApiDate(to), limit: String(PAGE) },
      parsePeriodOutputs,
    );
    if (outcome.kind === 'failed') {
      meta.failed(outcome);
      if (before) meta.stale();
      else meta.missing({ from, to });
    } else {
      const records = outcome.kind === 'ok' ? outcome.value : [];
      ctx.cache
        .prepare(
          `INSERT INTO period_ranges (key_id, system_id, grouping, from_date, to_date, json, fetched_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (key_id, system_id, grouping, from_date, to_date) DO UPDATE SET json = excluded.json, fetched_at_ms = excluded.fetched_at_ms`,
        )
        .run(ctx.keyId, ctx.systemId, group, from, to, JSON.stringify(records), outcome.sentAtMs);
    }
  }
  const row = load();
  if (!row) return [];
  meta.saw(Number(row.fetched_at_ms));
  return (JSON.parse(row.json) as PeriodOutput[]).sort((a, b) => (a.period < b.period ? -1 : 1));
}

export async function getPeriods(ctx: StoreContext, group: Grouping, from?: string, to?: string): Promise<Result> {
  if (from !== undefined) assertDate(from);
  if (to !== undefined) assertDate(to);
  if (from !== undefined && to !== undefined && from > to) throw new RangeError('from must not be after to');
  const meta = new MetaBuilder(ctx);
  const today = todayIn(ctx.tz, ctx.clock);
  const end = to === undefined || to > today ? today : to;
  if (to !== undefined && to > today) meta.warn(`dates after today (${today}) have no data yet`);
  if (from !== undefined && from > end) return { periods: [], meta: meta.build({ from: null, to: null }) };

  const endP = periodOf(end, group);
  const fromAligned = from === undefined || from === periodBounds(periodOf(from, group)).from;
  const endAligned = end === today || end === periodBounds(endP).to;
  if (endP === periodOf(today, group)) meta.warn('current period is partial');

  let periods: PeriodOutput[];
  if (!fromAligned || !endAligned) {
    if (from === undefined) throw new RangeError('from is required when to is not the last day of a period');
    if (daysBetween(from, end) > PAGE * (group === 'month' ? 28 : 365)) throw new RangeError('a partial-period range is too long');
    periods = await getPartialRange(ctx, group, from, end, meta);
  } else {
    const fromP = from === undefined ? null : periodOf(from, group);
    if (!covers(loadCoverage(ctx, group), fromP, endP) || isStale(ctx, group, loadCoverage(ctx, group), fromP, endP, today)) {
      await fetchHistory(ctx, group, fromP, endP, today, meta);
    }
    const cov = loadCoverage(ctx, group);
    const stored = loadPeriods(ctx, group, fromP, endP);
    if (!covers(cov, fromP, endP)) {
      const contiguous = cov !== null && cov.from !== null && endP <= cov.to;
      meta.missing({ from: from ?? null, to: contiguous ? addDays(periodBounds(cov.from!).from, -1) : end });
    } else if (isStale(ctx, group, cov, fromP, endP, today)) {
      meta.stale();
    }
    for (const s of stored) meta.saw(s.fetchedAtMs);
    periods = stored.map((s) => s.record);
  }
  const coverageFrom = from ?? (periods[0] ? periodBounds(periods[0].period).from : null);
  return { periods, meta: meta.build({ from: coverageFrom, to: end, periods: periodCoverage(periods, from ?? null, end) }) };
}

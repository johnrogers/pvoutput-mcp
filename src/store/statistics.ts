import { parseStatistic, type Statistic } from '../parse/statistic.js';
import { assertDate, isSettledDay, toApiDate, todayIn, wasSettledWhenFetched } from '../time.js';
import { DAY_MS, fetchOnce, HOUR_MS, type StoreContext } from './context.js';
import { type Meta, MetaBuilder } from './meta.js';

export async function getStatistics(
  ctx: StoreContext,
  from?: string,
  to?: string,
): Promise<{ stats: Statistic | null; meta: Meta }> {
  if (from !== undefined) assertDate(from);
  if (to !== undefined) assertDate(to);
  if (from !== undefined && to !== undefined && from > to) throw new RangeError('from must not be after to');
  const meta = new MetaBuilder(ctx);
  const select = ctx.cache.prepare(
    'SELECT json, fetched_at_ms FROM statistics WHERE key_id = ? AND system_id = ? AND from_date = ? AND to_date = ?',
  );
  const load = () => select.get(ctx.keyId, ctx.systemId, from ?? '', to ?? '') as { json: string; fetched_at_ms: number } | undefined;
  const before = load();
  const touchesUnsettled =
    to === undefined || !isSettledDay(to, ctx.tz, ctx.clock) || (before !== undefined && !wasSettledWhenFetched(to, ctx.tz, Number(before.fetched_at_ms)));
  const limit = touchesUnsettled ? HOUR_MS : 7 * DAY_MS;

  if (!before || ctx.clock() - Number(before.fetched_at_ms) > limit) {
    const params: Record<string, string> = { c: '1' };
    if (from !== undefined) params.df = toApiDate(from);
    if (to !== undefined) params.dt = toApiDate(to);
    const outcome = await fetchOnce(ctx, 'getstatistic', params, (body) => parseStatistic(body, { consumption: true }));
    if (outcome.kind === 'failed') {
      meta.failed(outcome);
      if (before) meta.stale();
      else meta.missing({ from: from ?? null, to: to ?? todayIn(ctx.tz, ctx.clock) });
    } else {
      const stats = outcome.kind === 'ok' ? outcome.value : null;
      ctx.cache
        .prepare(
          `INSERT INTO statistics (key_id, system_id, from_date, to_date, json, fetched_at_ms) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (key_id, system_id, from_date, to_date) DO UPDATE SET json = excluded.json, fetched_at_ms = excluded.fetched_at_ms`,
        )
        .run(ctx.keyId, ctx.systemId, from ?? '', to ?? '', JSON.stringify(stats), outcome.sentAtMs);
    }
  }

  const row = load();
  if (row) meta.saw(Number(row.fetched_at_ms));
  const stats = row ? (JSON.parse(row.json) as Statistic | null) : null;
  const coverage = { from: from ?? stats?.actual_date_from ?? null, to: to ?? stats?.actual_date_to ?? null };
  return { stats, meta: meta.build(coverage) };
}

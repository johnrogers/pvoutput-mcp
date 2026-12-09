import { parseSystem, type SystemInfo } from '../parse/system.js';
import { DAY_MS, fetchOnce, HOUR_MS, type StoreContext } from './context.js';
import { type Meta, MetaBuilder } from './meta.js';

export function storedSystemInfo(ctx: Pick<StoreContext, 'cache' | 'keyId' | 'systemId'>): SystemInfo | null {
  const row = ctx.cache.prepare('SELECT json FROM system_info WHERE key_id = ? AND system_id = ?').get(ctx.keyId, ctx.systemId) as
    | { json: string }
    | undefined;
  return row ? (JSON.parse(row.json) as SystemInfo) : null;
}

export async function getSystemInfo(ctx: StoreContext, opts: { refresh?: boolean } = {}): Promise<{ info: SystemInfo | null; meta: Meta }> {
  const meta = new MetaBuilder(ctx);
  const select = ctx.cache.prepare('SELECT json, fetched_at_ms FROM system_info WHERE key_id = ? AND system_id = ?');
  const load = () => select.get(ctx.keyId, ctx.systemId) as { json: string; fetched_at_ms: number } | undefined;
  const before = load();
  // Donor status is unknown without rate-limit headers, so such a reply is kept only briefly.
  const maxAge = before && (JSON.parse(before.json) as SystemInfo).donor === null ? HOUR_MS : DAY_MS;
  if (opts.refresh || !before || ctx.clock() - Number(before.fetched_at_ms) > maxAge) {
    const outcome = await fetchOnce(ctx, 'getsystem', { tz: '1' }, parseSystem);
    if (outcome.kind === 'ok') {
      ctx.cache
        .prepare(
          `INSERT INTO system_info (key_id, system_id, json, fetched_at_ms) VALUES (?, ?, ?, ?)
           ON CONFLICT (key_id, system_id) DO UPDATE SET json = excluded.json, fetched_at_ms = excluded.fetched_at_ms`,
        )
        .run(ctx.keyId, ctx.systemId, JSON.stringify(outcome.value), outcome.sentAtMs);
    } else if (outcome.kind === 'failed') {
      meta.failed(outcome);
      if (before) meta.stale();
      else meta.incomplete('system details could not be fetched');
    } else if (!before) {
      meta.incomplete('PVOutput returned no system details');
    }
  }
  const row = load();
  if (row) meta.saw(Number(row.fetched_at_ms));
  return { info: row ? (JSON.parse(row.json) as SystemInfo) : null, meta: meta.build({ from: null, to: null }) };
}

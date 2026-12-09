import type { DatabaseSync } from 'node:sqlite';
import type { Clock } from '../clock.js';
import type { Endpoint, RateLimitHeaders } from '../http/client.js';
import { PvoutputError } from '../http/errors.js';
import type { GatedClient } from '../http/gatedClient.js';

export interface StoreContext {
  cache: DatabaseSync;
  api: GatedClient;
  keyId: string;
  systemId: string;
  tz: string;
  clock: Clock;
}

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

export type Fetched<T> =
  | { kind: 'ok'; value: T; sentAtMs: number }
  | { kind: 'nodata'; sentAtMs: number }
  | Failed;

export interface Failed {
  kind: 'failed';
  retryAfterMs: number | null;
  message: string | null;
}

export async function fetchOnce<T>(
  ctx: StoreContext,
  endpoint: Endpoint,
  params: Record<string, string>,
  parse: (body: string, rateLimit: RateLimitHeaders | null) => T,
): Promise<Fetched<T>> {
  const sentAtMs = ctx.clock();
  try {
    const res = await ctx.api.request(endpoint, params);
    if ('denied' in res) return { kind: 'failed', retryAfterMs: res.retryAfterMs, message: null };
    if (res.kind === 'nodata') return { kind: 'nodata', sentAtMs };
    return { kind: 'ok', value: parse(res.body, res.rateLimit), sentAtMs };
  } catch (e) {
    // A bad key is a setup problem the caller must surface, not a gap in the data.
    if (!(e instanceof PvoutputError) || e.code === 'unauthorized') throw e;
    if (e.code === 'rate_limited') return { kind: 'failed', retryAfterMs: ctx.api.retryAfterMs(endpoint), message: null };
    return { kind: 'failed', retryAfterMs: null, message: e.message };
  }
}

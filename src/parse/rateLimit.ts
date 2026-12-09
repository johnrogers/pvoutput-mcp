import type { RateLimitHeaders } from '../http/client.js';

interface HeaderSource {
  get(name: string): string | null;
}

function parseNonNegativeInt(value: string | null): number | null {
  if (value === null || !/^\s*\d+\s*$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

export function parseRateLimitHeaders(headers: HeaderSource): RateLimitHeaders | null {
  const remaining = parseNonNegativeInt(headers.get('X-Rate-Limit-Remaining'));
  const limit = parseNonNegativeInt(headers.get('X-Rate-Limit-Limit'));
  const resetEpochS = parseNonNegativeInt(headers.get('X-Rate-Limit-Reset'));
  if (remaining === null || limit === null || resetEpochS === null) return null;
  if (remaining > limit) return null;
  return { remaining, limit, resetEpochS };
}

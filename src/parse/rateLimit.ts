import type { RateLimitHeaders } from '../http/client.js';

interface HeaderSource {
  get(name: string): string | null;
}

// PVOutput documents 60 requests an hour, or 300 for donors.
const MAX_LIMIT = 300;

function parseNonNegativeInt(value: string | null): number | null {
  if (value === null || !/^\s*\d+\s*$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function sanitizeRateLimit(value: unknown): RateLimitHeaders | null {
  if (typeof value !== 'object' || value === null) return null;
  const { remaining, limit, resetEpochS } = value as Record<string, unknown>;
  if (!isCount(remaining) || !isCount(limit) || !isCount(resetEpochS)) return null;
  if (remaining > limit || limit > MAX_LIMIT) return null;
  return { remaining, limit, resetEpochS };
}

export function parseRateLimitHeaders(headers: HeaderSource): RateLimitHeaders | null {
  return sanitizeRateLimit({
    remaining: parseNonNegativeInt(headers.get('X-Rate-Limit-Remaining')),
    limit: parseNonNegativeInt(headers.get('X-Rate-Limit-Limit')),
    resetEpochS: parseNonNegativeInt(headers.get('X-Rate-Limit-Reset')),
  });
}

export function headersShowExhausted(headers: HeaderSource): boolean {
  return parseNonNegativeInt(headers.get('X-Rate-Limit-Remaining')) === 0;
}

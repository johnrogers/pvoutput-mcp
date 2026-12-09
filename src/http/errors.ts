import { sanitizeRateLimit } from '../parse/rateLimit.js';
import type { Endpoint, RateLimitHeaders } from './client.js';

export type PvoutputErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'rate_limited'
  | 'bad_request'
  | 'server'
  | 'network'
  | 'timeout'
  | 'unparsable';

type MessageKey = PvoutputErrorCode | 'redirect';

/** Which quota a rate_limited error spent: the main hourly counter, or only getstatistic's own limit. */
export type QuotaScope = 'main' | 'stat';

const MESSAGES: Record<MessageKey, string> = {
  unauthorized:
    'PVOutput rejected the API key or system id (HTTP 401). Check that API access is enabled, that Save was clicked after creating the key, and that the key belongs to this system.',
  forbidden: 'PVOutput refused this request (HTTP 403).',
  rate_limited: 'PVOutput rate limit reached.',
  bad_request: 'PVOutput rejected the request as invalid.',
  server: 'PVOutput returned a server error.',
  redirect: 'PVOutput answered with a redirect, which is refused.',
  network: 'Could not reach PVOutput.',
  timeout: 'PVOutput did not answer in time.',
  unparsable: 'PVOutput returned a response that could not be read.',
};

const NO_DATA_TEXTS: Partial<Record<Endpoint, string>> = {
  getstatus: 'Bad request 400: No status found',
  getoutput: 'Bad request 400: No system or data found',
};

export class PvoutputError extends Error {
  readonly code: PvoutputErrorCode;
  readonly endpoint: Endpoint;
  readonly rateLimit: RateLimitHeaders | null;
  /** X-Rate-Limit-Remaining was 0: the main quota is spent, even when the full counter set is missing. */
  readonly exhausted: boolean;
  readonly quotaScope: QuotaScope | null;

  constructor(
    code: PvoutputErrorCode,
    endpoint: Endpoint,
    rateLimit: RateLimitHeaders | null,
    opts: { exhausted?: boolean; messageKey?: MessageKey; quotaScope?: QuotaScope } = {},
  ) {
    super(`${MESSAGES[opts.messageKey ?? code]} (${endpoint})`);
    this.name = 'PvoutputError';
    this.code = code;
    this.endpoint = endpoint;
    this.rateLimit = sanitizeRateLimit(rateLimit);
    this.exhausted = opts.exhausted === true || this.rateLimit?.remaining === 0;
    this.quotaScope = code === 'rate_limited' ? (opts.quotaScope ?? 'main') : null;
  }
}

export function mapError(
  endpoint: Endpoint,
  status: number,
  body: string,
  rl: RateLimitHeaders | null,
  exhausted: boolean = rl?.remaining === 0,
): PvoutputError | 'nodata' {
  if (status === 400 && body.trim() === NO_DATA_TEXTS[endpoint]) return 'nodata';
  const opts = { exhausted };
  if (status === 401) return new PvoutputError('unauthorized', endpoint, rl, opts);
  if (status === 403) {
    // The 403 texts are unverified, so fail closed: blocking getstatistic until the reset costs little.
    const mainLimit = /exceed/i.test(body) || exhausted;
    if (mainLimit) return new PvoutputError('rate_limited', endpoint, rl, { ...opts, quotaScope: 'main' });
    if (endpoint === 'getstatistic') return new PvoutputError('rate_limited', endpoint, rl, { ...opts, quotaScope: 'stat' });
    return new PvoutputError('forbidden', endpoint, rl, opts);
  }
  if (status === 429) return new PvoutputError('rate_limited', endpoint, rl, opts);
  if (status >= 300 && status < 400) return new PvoutputError('network', endpoint, rl, { ...opts, messageKey: 'redirect' });
  if (status >= 400 && status < 500) return new PvoutputError('bad_request', endpoint, rl, opts);
  return new PvoutputError('server', endpoint, rl, opts);
}

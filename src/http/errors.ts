import type { Endpoint, RateLimitHeaders } from './client.js';

export type PvoutputErrorCode =
  | 'unauthorized'
  | 'rate_limited'
  | 'bad_request'
  | 'server'
  | 'network'
  | 'timeout'
  | 'unparsable';

type MessageKey = PvoutputErrorCode | 'forbidden' | 'redirect';

const MESSAGES: Record<MessageKey, string> = {
  unauthorized:
    'PVOutput rejected the API key or system id (HTTP 401). Check that API access is enabled, that Save was clicked after creating the key, and that the key belongs to this system.',
  forbidden: 'PVOutput refused this request (HTTP 403).',
  rate_limited: 'PVOutput rate limit reached (HTTP 403).',
  bad_request: 'PVOutput rejected the request as invalid.',
  server: 'PVOutput returned a server error.',
  redirect: 'PVOutput answered with a redirect, which is refused.',
  network: 'Could not reach PVOutput.',
  timeout: 'PVOutput did not answer in time.',
  unparsable: 'PVOutput returned a response that could not be read.',
};

const NO_DATA_TEXTS = ['No status found', 'No system or data found'];

export class PvoutputError extends Error {
  readonly code: PvoutputErrorCode;
  readonly endpoint: Endpoint;
  readonly rateLimit: RateLimitHeaders | null;

  constructor(code: PvoutputErrorCode, endpoint: Endpoint, rateLimit: RateLimitHeaders | null, messageKey: MessageKey = code) {
    super(`${MESSAGES[messageKey]} (${endpoint})`);
    this.name = 'PvoutputError';
    this.code = code;
    this.endpoint = endpoint;
    this.rateLimit = rateLimit === null ? null : { ...rateLimit };
  }
}

export function mapError(
  endpoint: Endpoint,
  status: number,
  body: string,
  rl: RateLimitHeaders | null,
): PvoutputError | 'nodata' {
  if (status === 400 && NO_DATA_TEXTS.some((text) => body.includes(text))) return 'nodata';
  if (status === 401) return new PvoutputError('unauthorized', endpoint, rl);
  if (status === 403) {
    return /exceed/i.test(body)
      ? new PvoutputError('rate_limited', endpoint, rl)
      : new PvoutputError('unauthorized', endpoint, rl, 'forbidden');
  }
  if (status === 429) return new PvoutputError('rate_limited', endpoint, rl);
  if (status >= 300 && status < 400) return new PvoutputError('network', endpoint, rl, 'redirect');
  if (status >= 400 && status < 500) return new PvoutputError('bad_request', endpoint, rl);
  return new PvoutputError('server', endpoint, rl);
}

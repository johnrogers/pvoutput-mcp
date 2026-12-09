import { headersShowExhausted, parseRateLimitHeaders, sanitizeRateLimit } from '../parse/rateLimit.js';
import { mapError, PvoutputError, type PvoutputErrorCode } from './errors.js';

export type Endpoint = 'getsystem' | 'getoutput' | 'getstatus' | 'getstatistic';

export interface RateLimitHeaders {
  remaining: number;
  limit: number;
  resetEpochS: number;
}

export interface ResponseHead {
  status: number;
  rateLimit: RateLimitHeaders | null;
  /** X-Rate-Limit-Remaining was 0, even if the other rate-limit headers were missing or invalid. */
  exhausted: boolean;
}

export interface RawResponse {
  status: number;
  body: string;
  rateLimit: RateLimitHeaders | null;
  exhausted?: boolean;
}

export type Transport = (
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  onHead?: (head: ResponseHead) => void,
) => Promise<RawResponse>;

export type ApiResult =
  | { kind: 'ok'; body: string; rateLimit: RateLimitHeaders | null; exhausted: boolean }
  | { kind: 'nodata'; rateLimit: RateLimitHeaders | null; exhausted: boolean };

export interface HttpClient {
  request(endpoint: Endpoint, params: Record<string, string>): Promise<ApiResult>;
}

const ORIGIN = 'https://pvoutput.org';
const BASE_URL = `${ORIGIN}/service/r2/`;
const DEFAULT_TIMEOUT_MS = 30_000;

const ENDPOINT_PATHS: ReadonlyMap<string, string> = new Map<Endpoint, string>([
  ['getsystem', 'getsystem.jsp'],
  ['getoutput', 'getoutput.jsp'],
  ['getstatus', 'getstatus.jsp'],
  ['getstatistic', 'getstatistic.jsp'],
]);

const ALLOWED_PARAMS: Record<Endpoint, ReadonlySet<string>> = {
  getsystem: new Set(['tz']),
  getoutput: new Set(['df', 'dt', 'a', 'limit']),
  getstatus: new Set(['d', 'h', 'asc', 'limit']),
  getstatistic: new Set(['df', 'dt', 'c']),
};

const HEADER_SAFE_KEY = /^[\x21-\x7e]{16,}$/;
const SYSTEM_ID = /^\d+$/;

export function createFetchTransport(fetchImpl: typeof fetch = fetch): Transport {
  return async (url, headers, signal, onHead) => {
    const response = await fetchImpl(url, { method: 'GET', headers, signal, redirect: 'error' });
    const rateLimit = parseRateLimitHeaders(response.headers);
    const exhausted = headersShowExhausted(response.headers);
    onHead?.({ status: response.status, rateLimit, exhausted });
    const body = await response.text();
    return { status: response.status, body, rateLimit, exhausted };
  };
}

const TIMED_OUT = Symbol('timed out');

// The body (and so any "exceed" text) is unknown, so any 403 or 429 counts as the rate limit.
function failedReadCode(head: ResponseHead | null, fallback: 'network' | 'timeout' | 'unparsable'): PvoutputErrorCode {
  if (head === null) return fallback;
  if (head.status === 403 || head.status === 429) return 'rate_limited';
  if (head.status === 401) return 'unauthorized';
  if (head.status >= 500) return 'server';
  return fallback;
}

function failedRead(endpoint: Endpoint, head: ResponseHead | null, fallback: 'network' | 'timeout' | 'unparsable'): PvoutputError {
  return new PvoutputError(failedReadCode(head, fallback), endpoint, head?.rateLimit ?? null, { exhausted: head?.exhausted });
}

function normalizeResponse(result: unknown): RawResponse | null {
  try {
    if (typeof result !== 'object' || result === null) return null;
    const { status, body, rateLimit: reported, exhausted } = result as Record<string, unknown>;
    if (typeof status !== 'number' || !Number.isInteger(status) || typeof body !== 'string') return null;
    const rateLimit = sanitizeRateLimit(reported);
    return { status, body, rateLimit, exhausted: exhausted === true || rateLimit?.remaining === 0 };
  } catch {
    return null;
  }
}

function copyHead(head: unknown): ResponseHead | null {
  if (typeof head !== 'object' || head === null) return null;
  const { status, rateLimit, exhausted } = head as Record<string, unknown>;
  if (typeof status !== 'number') return null;
  return { status, rateLimit: sanitizeRateLimit(rateLimit), exhausted: exhausted === true };
}

export function createHttpClient(opts: {
  apiKey: string;
  systemId: string;
  transport?: Transport;
  timeoutMs?: number;
}): HttpClient {
  const apiKey = opts.apiKey;
  const systemId = opts.systemId;
  if (!HEADER_SAFE_KEY.test(apiKey) || !SYSTEM_ID.test(systemId)) {
    throw new TypeError('PVOutput API key or system id has an invalid format');
  }
  const transport = opts.transport ?? createFetchTransport();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function send(endpoint: Endpoint, url: URL): Promise<RawResponse> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(TIMED_OUT);
      }, timeoutMs);
    });
    const headers = {
      'X-Pvoutput-Apikey': apiKey,
      'X-Pvoutput-SystemId': systemId,
      'X-Rate-Limit': '1',
    };
    let head: ResponseHead | null = null;
    const onHead = (h: ResponseHead) => {
      head = copyHead(h);
    };
    let raw: RawResponse | null | typeof TIMED_OUT;
    try {
      const result = await Promise.race([transport(url, headers, controller.signal, onHead), timeout]);
      // Read inside the guard: a transport's getters can throw errors that carry the request headers.
      raw = result === TIMED_OUT ? TIMED_OUT : normalizeResponse(result);
    } catch {
      // Always a fresh error without cause: transport errors can carry the request, its headers and so the key.
      throw failedRead(endpoint, head, controller.signal.aborted ? 'timeout' : 'network');
    } finally {
      clearTimeout(timer);
    }
    if (raw === TIMED_OUT) throw failedRead(endpoint, head, 'timeout');
    const reported = head as ResponseHead | null;
    if (raw === null) throw failedRead(endpoint, reported, 'unparsable');
    if (reported === null) return raw;
    return {
      ...raw,
      rateLimit: raw.rateLimit ?? reported.rateLimit,
      exhausted: raw.exhausted === true || reported.exhausted,
    };
  }

  return {
    async request(endpoint, params) {
      const path = ENDPOINT_PATHS.get(endpoint);
      if (path === undefined) throw new TypeError('Unsupported PVOutput endpoint');
      const url = new URL(path, BASE_URL);
      if (url.origin !== ORIGIN) throw new TypeError('Unsupported PVOutput endpoint');
      const allowed = ALLOWED_PARAMS[endpoint];
      for (const [name, value] of Object.entries(params)) {
        if (!allowed.has(name)) throw new TypeError(`Unsupported parameter for ${endpoint}`);
        if (value.includes(apiKey)) throw new TypeError(`Refused a parameter value for ${endpoint}`);
        url.searchParams.set(name, value);
      }

      const raw = await send(endpoint, url);
      if (raw.status === 200) {
        if (raw.body.includes(apiKey)) throw new PvoutputError('unparsable', endpoint, raw.rateLimit, { exhausted: raw.exhausted });
        return { kind: 'ok', body: raw.body, rateLimit: raw.rateLimit, exhausted: raw.exhausted === true };
      }
      const mapped = mapError(endpoint, raw.status, raw.body, raw.rateLimit, raw.exhausted);
      if (mapped === 'nodata') return { kind: 'nodata', rateLimit: raw.rateLimit, exhausted: raw.exhausted === true };
      throw mapped;
    },
  };
}

import { parseRateLimitHeaders } from '../parse/rateLimit.js';
import { mapError, PvoutputError } from './errors.js';

export type Endpoint = 'getsystem' | 'getoutput' | 'getstatus' | 'getstatistic';

export interface RateLimitHeaders {
  remaining: number;
  limit: number;
  resetEpochS: number;
}

export interface RawResponse {
  status: number;
  body: string;
  rateLimit: RateLimitHeaders | null;
}

export type Transport = (
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  onRateLimit?: (rateLimit: RateLimitHeaders | null) => void,
) => Promise<RawResponse>;

export type ApiResult =
  | { kind: 'ok'; body: string; rateLimit: RateLimitHeaders | null }
  | { kind: 'nodata'; rateLimit: RateLimitHeaders | null };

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

const HEADER_SAFE_KEY = /^[\x21-\x7e]+$/;
const SYSTEM_ID = /^\d+$/;

export function createFetchTransport(fetchImpl: typeof fetch = fetch): Transport {
  return async (url, headers, signal, onRateLimit) => {
    const response = await fetchImpl(url, { method: 'GET', headers, signal, redirect: 'error' });
    const rateLimit = parseRateLimitHeaders(response.headers);
    onRateLimit?.(rateLimit);
    const body = await response.text();
    return { status: response.status, body, rateLimit };
  };
}

const TIMED_OUT = Symbol('timed out');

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
    let seenRateLimit: RateLimitHeaders | null = null;
    const onRateLimit = (rl: RateLimitHeaders | null) => {
      seenRateLimit = rl;
    };
    let result: RawResponse | typeof TIMED_OUT;
    try {
      result = await Promise.race([transport(url, headers, controller.signal, onRateLimit), timeout]);
    } catch {
      // Always a fresh error without cause: transport errors can carry the request, its headers and so the key.
      throw new PvoutputError(controller.signal.aborted ? 'timeout' : 'network', endpoint, seenRateLimit);
    } finally {
      clearTimeout(timer);
    }
    if (result === TIMED_OUT) throw new PvoutputError('timeout', endpoint, seenRateLimit);
    return result;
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
        if (raw.body.includes(apiKey)) throw new PvoutputError('unparsable', endpoint, raw.rateLimit);
        return { kind: 'ok', body: raw.body, rateLimit: raw.rateLimit };
      }
      const mapped = mapError(endpoint, raw.status, raw.body, raw.rateLimit);
      if (mapped === 'nodata') return { kind: 'nodata', rateLimit: raw.rateLimit };
      throw mapped;
    },
  };
}

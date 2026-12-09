import type { BudgetGate, Denied, QuotaKind, SettleOutcome } from '../budget/gate.js';
import type { ApiResult, Endpoint, HttpClient } from './client.js';
import { log } from '../log.js';
import { PvoutputError } from './errors.js';

export type GatedResult = ApiResult | Denied;

export interface GatedClient {
  request(endpoint: Endpoint, params: Record<string, string>): Promise<GatedResult>;
  retryAfterMs(endpoint: Endpoint): number | null;
}

function quotaKind(endpoint: Endpoint): QuotaKind {
  return endpoint === 'getstatistic' ? 'stat' : 'main';
}

export function createGatedClient(http: HttpClient, gate: BudgetGate): GatedClient {
  return {
    async request(endpoint, params) {
      const reservation = gate.reserve(quotaKind(endpoint));
      if ('denied' in reservation) return reservation;
      let outcome: SettleOutcome = { rateLimit: null, exhausted: false };
      try {
        const result = await http.request(endpoint, params);
        outcome = { rateLimit: result.rateLimit, exhausted: result.exhausted };
        return result;
      } catch (e) {
        if (e instanceof PvoutputError) {
          outcome = { rateLimit: e.rateLimit, exhausted: e.exhausted, error: { code: e.code, quotaScope: e.quotaScope } };
        }
        throw e;
      } finally {
        // The reservation is already counted as spent, so a failed settle errs on the safe side.
        try {
          gate.settle(reservation, outcome);
        } catch (e) {
          log('error', `could not record the rate-limit outcome: ${e instanceof Error ? e.message : 'unknown error'}`);
        }
      }
    },
    retryAfterMs(endpoint) {
      return gate.retryAfterMs(quotaKind(endpoint));
    },
  };
}

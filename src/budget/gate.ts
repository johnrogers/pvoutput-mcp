import type { DatabaseSync } from 'node:sqlite';
import type { Clock } from '../clock.js';
import { immediate } from '../db/open.js';
import type { RateLimitHeaders } from '../http/client.js';
import type { PvoutputErrorCode, QuotaScope } from '../http/errors.js';

export type QuotaKind = 'main' | 'stat';

export interface GateOptions {
  db: DatabaseSync;
  keyId: string;
  clock: Clock;
  reserve?: number;
}

export interface Reservation {
  kind: QuotaKind;
}

export interface Denied {
  denied: true;
  reason: 'budget' | 'stat_budget' | 'blocked' | 'stat_blocked';
  retryAfterMs: number;
}

export interface SettleOutcome {
  rateLimit: RateLimitHeaders | null;
  exhausted: boolean;
  error?: { code: PvoutputErrorCode; quotaScope: QuotaScope | null };
}

export interface BudgetSnapshot {
  windowResetS: number | null;
  windowKnown: boolean;
  remaining: number;
  limit: number;
  statUsed: number;
  blockedUntilS: number;
  statBlockedUntilS: number;
}

export const DEFAULT_RESERVE = 10;
const ASSUMED_LIMIT = 60;
const DONOR_LIMIT = 300;
const HOUR_S = 3600;
const FALLBACK_GRACE_S = 60;
// PVOutput resets at the top of the next hour; allow some clock skew either side.
const MAX_RESET_AHEAD_S = HOUR_S + 300;
// A known window is kept this long past its reset, in case the local clock runs ahead of PVOutput's.
const CLOCK_SKEW_S = 60;

function nextTopOfHour(nowS: number): number {
  return (Math.floor(nowS / HOUR_S) + 1) * HOUR_S;
}

function statLimit(limit: number): number {
  return limit >= DONOR_LIMIT ? 60 : 12;
}

function plausible(rl: RateLimitHeaders | null, nowS: number): RateLimitHeaders | null {
  if (rl === null) return null;
  return rl.resetEpochS > nowS - CLOCK_SKEW_S && rl.resetEpochS <= nowS + MAX_RESET_AHEAD_S ? rl : null;
}

function windowEndS(s: BudgetSnapshot): number | null {
  if (s.windowResetS === null) return null;
  return s.windowKnown ? s.windowResetS + CLOCK_SKEW_S : s.windowResetS;
}

type Row = {
  key_id: string;
  window_reset_s: number | null;
  window_known: number;
  remaining: number;
  limit_: number;
  stat_used: number;
  blocked_until_s: number;
  stat_blocked_until_s: number;
};

export class BudgetGate {
  readonly #db: DatabaseSync;
  readonly #keyId: string;
  readonly #clock: Clock;
  readonly #reserve: number;

  constructor(opts: GateOptions) {
    this.#db = opts.db;
    this.#keyId = opts.keyId;
    this.#clock = opts.clock;
    this.#reserve = opts.reserve ?? DEFAULT_RESERVE;
  }

  reserve(kind: QuotaKind): Reservation | Denied {
    return immediate(this.#db, () => {
      const nowMs = this.#clock();
      const nowS = nowMs / 1000;
      const s = this.#load();
      const denied = (reason: Denied['reason'], untilS: number): Denied => ({
        denied: true,
        reason,
        retryAfterMs: Math.max(0, Math.ceil(untilS * 1000 - nowMs)),
      });
      if (s.blockedUntilS > nowS) return denied('blocked', s.blockedUntilS);
      if (kind === 'stat' && s.statBlockedUntilS > nowS) return denied('stat_blocked', s.statBlockedUntilS);
      const end = windowEndS(s);
      if (end === null || end <= nowS) {
        Object.assign(s, { windowResetS: nextTopOfHour(nowS), windowKnown: false, remaining: ASSUMED_LIMIT, limit: ASSUMED_LIMIT, statUsed: 0 });
      }
      const windowEnd = windowEndS(s)!;
      if (s.remaining <= this.#reserve) {
        this.#save(s);
        return denied('budget', windowEnd);
      }
      if (kind === 'stat' && s.statUsed >= statLimit(s.limit)) {
        this.#save(s);
        return denied('stat_budget', windowEnd);
      }
      s.remaining -= 1;
      if (kind === 'stat') s.statUsed += 1;
      this.#save(s);
      return { kind };
    });
  }

  settle(reservation: Reservation, outcome: SettleOutcome): void {
    immediate(this.#db, () => {
      const nowS = this.#clock() / 1000;
      const s = this.#load();
      const rl = plausible(outcome.rateLimit, nowS);
      if (rl !== null) this.#merge(s, rl);

      let blockMain = outcome.exhausted;
      if (outcome.error?.code === 'rate_limited') {
        const statOnly = reservation.kind === 'stat' && outcome.error.quotaScope === 'stat';
        // Without counters we can't tell whether the main quota is also spent, so block everything.
        const end = windowEndS(s);
        if (statOnly && rl !== null && rl.remaining > this.#reserve && end !== null) {
          s.statBlockedUntilS = Math.max(s.statBlockedUntilS, end);
          s.statUsed = statLimit(s.limit);
        } else {
          blockMain = true;
        }
      }
      if (blockMain) {
        const until = rl !== null ? rl.resetEpochS + CLOCK_SKEW_S : nextTopOfHour(nowS) + FALLBACK_GRACE_S;
        s.remaining = 0;
        s.blockedUntilS = Math.max(s.blockedUntilS, until);
      }
      this.#save(s);
    });
  }

  retryAfterMs(kind: QuotaKind): number | null {
    const nowMs = this.#clock();
    const s = this.#load();
    const untilS = kind === 'stat' ? Math.max(s.blockedUntilS, s.statBlockedUntilS) : s.blockedUntilS;
    return untilS * 1000 > nowMs ? Math.ceil(untilS * 1000 - nowMs) : null;
  }

  snapshot(): BudgetSnapshot {
    return this.#load();
  }

  #merge(s: BudgetSnapshot, rl: RateLimitHeaders): void {
    const sameWindow = s.windowKnown && rl.resetEpochS === s.windowResetS;
    if (sameWindow) {
      s.remaining = Math.min(s.remaining, rl.remaining);
      s.limit = rl.limit;
      return;
    }
    const laterWindow = s.windowResetS === null || rl.resetEpochS > s.windowResetS;
    if (!laterWindow && s.windowKnown) return;
    if (laterWindow) s.statUsed = 0;
    s.windowResetS = rl.resetEpochS;
    s.windowKnown = true;
    s.remaining = rl.remaining;
    s.limit = rl.limit;
  }

  #load(): BudgetSnapshot {
    const row = this.#db.prepare('SELECT * FROM budget WHERE key_id = ?').get(this.#keyId) as Row | undefined;
    if (!row) {
      return { windowResetS: null, windowKnown: false, remaining: ASSUMED_LIMIT, limit: ASSUMED_LIMIT, statUsed: 0, blockedUntilS: 0, statBlockedUntilS: 0 };
    }
    return {
      windowResetS: row.window_reset_s === null ? null : Number(row.window_reset_s),
      windowKnown: Number(row.window_known) === 1,
      remaining: Number(row.remaining),
      limit: Number(row.limit_),
      statUsed: Number(row.stat_used),
      blockedUntilS: Number(row.blocked_until_s),
      statBlockedUntilS: Number(row.stat_blocked_until_s),
    };
  }

  #save(s: BudgetSnapshot): void {
    this.#db
      .prepare(
        `INSERT INTO budget (key_id, window_reset_s, window_known, remaining, limit_, stat_used, blocked_until_s, stat_blocked_until_s)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (key_id) DO UPDATE SET window_reset_s = excluded.window_reset_s, window_known = excluded.window_known,
           remaining = excluded.remaining, limit_ = excluded.limit_, stat_used = excluded.stat_used,
           blocked_until_s = excluded.blocked_until_s, stat_blocked_until_s = excluded.stat_blocked_until_s`,
      )
      .run(this.#keyId, s.windowResetS, s.windowKnown ? 1 : 0, s.remaining, s.limit, s.statUsed, s.blockedUntilS, s.statBlockedUntilS);
  }
}

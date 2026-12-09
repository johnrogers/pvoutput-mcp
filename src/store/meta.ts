import { formatLocalTime } from '../time.js';
import type { Failed, StoreContext } from './context.js';

export interface DateRange {
  /** null means from the start of the system's history. */
  from: string | null;
  to: string;
}

export interface PeriodCoverage {
  period: string;
  days_in_period: number;
  days_with_output: number | null;
}

export interface Coverage {
  from: string | null;
  to: string | null;
  periods?: PeriodCoverage[];
}

export interface Meta {
  fetched_at: string | null;
  coverage: Coverage;
  complete: boolean;
  remaining?: DateRange[];
  retry_after?: string;
  stale: boolean;
  warnings: string[];
}

export class MetaBuilder {
  #oldestMs: number | null = null;
  #stale = false;
  #incomplete = false;
  #remaining: DateRange[] = [];
  #retryAtMs: number | null = null;
  #warnings: string[] = [];

  constructor(private readonly ctx: Pick<StoreContext, 'tz' | 'clock'>) {}

  saw(fetchedAtMs: number): void {
    if (this.#oldestMs === null || fetchedAtMs < this.#oldestMs) this.#oldestMs = fetchedAtMs;
  }

  stale(): void {
    this.#stale = true;
  }

  missing(range: DateRange): void {
    this.#remaining.push(range);
  }

  incomplete(warning: string): void {
    this.#incomplete = true;
    this.warn(warning);
  }

  warn(text: string): void {
    if (!this.#warnings.includes(text)) this.#warnings.push(text);
  }

  failed(f: Failed): void {
    if (f.retryAfterMs !== null) {
      const at = this.ctx.clock() + f.retryAfterMs;
      if (this.#retryAtMs === null || at > this.#retryAtMs) this.#retryAtMs = at;
    }
    if (f.message !== null) this.warn(f.message);
  }

  build(coverage: Coverage): Meta {
    const meta: Meta = {
      fetched_at: this.#oldestMs === null ? null : new Date(this.#oldestMs).toISOString(),
      coverage,
      complete: this.#remaining.length === 0 && !this.#incomplete,
      stale: this.#stale,
      warnings: [...this.#warnings],
    };
    if (this.#remaining.length > 0) meta.remaining = [...this.#remaining];
    if (this.#retryAtMs !== null) {
      meta.retry_after = formatLocalTime(this.#retryAtMs, this.ctx.tz);
      meta.warnings.unshift(`PVOutput rate limit reached, resets at ${meta.retry_after}; served what is stored`);
    }
    if (this.#stale) meta.warnings.push('some data is past its freshness limit and was served from the local store');
    return meta;
  }
}

export function contiguousRanges(dates: string[], next: (d: string) => string): DateRange[] {
  const out: DateRange[] = [];
  for (const d of dates) {
    const last = out.at(-1);
    if (last && next(last.to) === d) last.to = d;
    else out.push({ from: d, to: d });
  }
  return out;
}

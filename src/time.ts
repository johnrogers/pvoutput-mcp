import type { Clock } from './clock.js';

export type Grouping = 'month' | 'year';

const DAY_MS = 86_400_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function utcMs(date: string): number {
  const m = DATE.exec(date);
  const ms = m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
  if (!m || Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== date) {
    throw new RangeError('Dates must be valid and written as YYYY-MM-DD');
  }
  return ms;
}

export function assertDate(date: string): void {
  utcMs(date);
}

function parts(epochMs: number, tz: string, withTime: boolean): Record<string, string> {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...(withTime ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' as const } : {}),
  });
  return Object.fromEntries(fmt.formatToParts(epochMs).map((p) => [p.type, p.value]));
}

export function todayIn(tz: string, clock: Clock): string {
  const p = parts(clock(), tz, false);
  return `${p.year}-${p.month}-${p.day}`;
}

export function formatLocalTime(epochMs: number, tz: string): string {
  const p = parts(epochMs, tz, true);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

export function addDays(date: string, n: number): string {
  return new Date(utcMs(date) + n * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((utcMs(b) - utcMs(a)) / DAY_MS);
}

export function eachDate(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export function toApiDate(date: string): string {
  assertDate(date);
  return date.replaceAll('-', '');
}

export function periodOf(date: string, group: Grouping): string {
  assertDate(date);
  return group === 'month' ? date.slice(0, 7) : date.slice(0, 4);
}

export function periodBounds(period: string): { from: string; to: string } {
  if (/^\d{4}$/.test(period)) return { from: `${period}-01-01`, to: `${period}-12-31` };
  const from = `${period}-01`;
  const nextMonth = addDays(from, 31).slice(0, 7);
  return { from, to: addDays(`${nextMonth}-01`, -1) };
}

export function previousPeriod(period: string): string {
  if (/^\d{4}$/.test(period)) return String(Number(period) - 1).padStart(4, '0');
  return addDays(`${period}-01`, -1).slice(0, 7);
}

// Settled means more than 3 days before today: PVOutput uploads and edits usually land within that.
export function isSettledDay(date: string, tz: string, clock: Clock): boolean {
  return date <= addDays(todayIn(tz, clock), -4);
}

export function wasSettledWhenFetched(date: string, tz: string, fetchedAtMs: number): boolean {
  return isSettledDay(date, tz, () => fetchedAtMs);
}

export function isSettledPeriod(period: string, tz: string, clock: Clock): boolean {
  return isSettledDay(periodBounds(period).to, tz, clock);
}

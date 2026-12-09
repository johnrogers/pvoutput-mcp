import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { StatusReading } from '../parse/status.js';
import type { StoreContext } from '../store/context.js';
import { getDays } from '../store/days.js';
import { getIntraday } from '../store/intraday.js';
import { getPeriods } from '../store/periods.js';
import { getStatistics } from '../store/statistics.js';
import { dataResult } from './format.js';
import type { SystemDetails } from './server.js';

export type WithContext = (fn: (ctx: StoreContext, system: SystemDetails) => Promise<CallToolResult>) => Promise<CallToolResult>;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD');

const COMPARE =
  'Check meta.coverage and compare like with like: never compare a partial current period with a full past one, and check meta.complete before drawing conclusions.';
const NULLS = 'Consumption and import fields are often null because many systems upload generation only; null means not reported, not zero.';
const WEATHER =
  'Year-on-year efficiency differences are usually weather, so do not conclude the panels have degraded from one comparison.';
const REFRESH = 'Set refresh: true only when the user says they have corrected or uploaded old data in PVOutput (at most 366 days).';
const DATES = "Dates are YYYY-MM-DD in the system's local time zone.";

export function registerTools(server: McpServer, withContext: WithContext): void {
  server.registerTool(
    'get_system',
    {
      description:
        "The PVOutput system's details: name, size, panels, inverter, orientation, tilt, install date, location, time zone and donor status.",
      inputSchema: {},
    },
    () =>
      withContext(async (_ctx, system) => {
        const { timeZone: _reported, ...info } = system.info;
        return dataResult({ ...info, time_zone: system.tz }, system.meta);
      }),
  );

  server.registerTool(
    'get_periods',
    {
      description: [
        'Monthly or yearly totals from PVOutput: generation, export, consumption, imports, number of days with output, and efficiency.',
        'This is the cheap way to compare months or years; prefer it over get_daily for whole periods.',
        'from and to are dates. Whole periods come from the cached history. A range that starts or ends mid-period (e.g. 1-10 December this year vs 1-10 December last year) is answered for exactly those dates.',
        COMPARE,
        NULLS,
        WEATHER,
        DATES,
      ].join(' '),
      inputSchema: {
        group: z.enum(['month', 'year']),
        from: date.optional().describe('First date (default: start of history)'),
        to: date.optional().describe('Last date (default: today)'),
      },
    },
    ({ group, from, to }) =>
      withContext(async (ctx) => {
        const res = await getPeriods(ctx, group, from, to);
        return dataResult({ periods: res.periods }, res.meta);
      }),
  );

  server.registerTool(
    'get_daily',
    {
      description: [
        'Per-day results: generation, export, consumption, peak power and time, conditions, temperatures, imports and efficiency.',
        'Use only for day-level detail or like-for-like partial periods (e.g. 1-10 December this year vs 1-10 December last year); use get_periods to compare whole months or years.',
        COMPARE,
        NULLS,
        REFRESH,
        DATES,
      ].join(' '),
      inputSchema: { from: date, to: date, refresh: z.boolean().optional() },
    },
    ({ from, to, refresh }) =>
      withContext(async (ctx) => {
        const res = await getDays(ctx, from, to, { refresh });
        return dataResult({ days: res.days }, res.meta);
      }),
  );

  server.registerTool(
    'get_statistics',
    {
      description: [
        'Totals and averages over a date range (default: the whole lifetime): generation, export, consumption, average/min/max daily generation, average efficiency, and record efficiency with its date.',
        COMPARE,
        NULLS,
        WEATHER,
        DATES,
      ].join(' '),
      inputSchema: { from: date.optional(), to: date.optional() },
    },
    ({ from, to }) =>
      withContext(async (ctx) => {
        const res = await getStatistics(ctx, from, to);
        return dataResult(res.stats, res.meta);
      }),
  );

  server.registerTool(
    'get_intraday',
    {
      description: [
        "One day's live readings (default: today).",
        "detail 'summary' (default) gives energy, peak power, first and last reading and the reading interval; 'readings' adds every reading with its time.",
        'Today changes every few minutes; finished days are cached.',
        REFRESH,
        DATES,
      ].join(' '),
      inputSchema: {
        date: date.optional(),
        detail: z.enum(['summary', 'readings']).optional(),
        refresh: z.boolean().optional(),
      },
    },
    ({ date: day, detail, refresh }) =>
      withContext(async (ctx) => {
        const res = await getIntraday(ctx, day, { refresh });
        const summary = summarise(res.meta.coverage.from ?? day ?? null, res.readings);
        return dataResult(detail === 'readings' ? { ...summary, readings: res.readings } : summary, res.meta);
      }),
  );
}

function minutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h! * 60 + m!;
}

function lastValue(readings: StatusReading[], pick: (r: StatusReading) => number | null): number | null {
  for (let i = readings.length - 1; i >= 0; i--) {
    const v = pick(readings[i]!);
    if (v !== null) return v;
  }
  return null;
}

// The most common gap between readings, so a system on a 10- or 15-minute interval isn't assumed to be on 5.
function intervalMinutes(readings: StatusReading[]): number | null {
  const counts = new Map<number, number>();
  for (let i = 1; i < readings.length; i++) {
    const gap = minutes(readings[i]!.time) - minutes(readings[i - 1]!.time);
    if (gap > 0) counts.set(gap, (counts.get(gap) ?? 0) + 1);
  }
  let best: number | null = null;
  for (const [gap, n] of counts) if (best === null || n > counts.get(best)! || (n === counts.get(best)! && gap < best)) best = gap;
  return best;
}

export function summarise(day: string | null, readings: StatusReading[]) {
  let peak: StatusReading | null = null;
  for (const r of readings) if (r.power_w !== null && (peak === null || r.power_w > peak.power_w!)) peak = r;
  return {
    date: day,
    reading_count: readings.length,
    first_reading: readings[0]?.time ?? null,
    last_reading: readings.at(-1)?.time ?? null,
    interval_min: intervalMinutes(readings),
    energy_wh: lastValue(readings, (r) => r.energy_wh),
    peak_power_w: peak?.power_w ?? null,
    peak_time: peak?.time ?? null,
    energy_consumption_wh: lastValue(readings, (r) => r.energy_consumption_wh),
  };
}

import type { DatabaseSync } from 'node:sqlite';
import { immediate } from '../db/open.js';

const CACHE_TABLES = ['days', 'periods', 'period_coverage', 'period_ranges', 'readings', 'reading_days', 'statistics', 'system_info'];

export const CACHE_CLEAR_USAGE = 'Usage: pvoutput-mcp cache clear [--system <id>]';

export function runCacheClear(argv: readonly string[], deps: { cacheDb: DatabaseSync; out: (text: string) => void }): number {
  let systemId: string | null = null;
  if (argv.length > 0) {
    if (argv.length !== 2 || argv[0] !== '--system' || !/^\d+$/.test(argv[1]!)) {
      deps.out(CACHE_CLEAR_USAGE);
      return 2;
    }
    systemId = argv[1]!;
  }
  immediate(deps.cacheDb, () => {
    for (const table of CACHE_TABLES) {
      if (systemId === null) deps.cacheDb.prepare(`DELETE FROM ${table}`).run();
      else deps.cacheDb.prepare(`DELETE FROM ${table} WHERE system_id = ?`).run(systemId);
    }
  });
  deps.out(systemId === null ? 'Cleared all cached PVOutput data.' : `Cleared cached PVOutput data for system ${systemId}.`);
  return 0;
}

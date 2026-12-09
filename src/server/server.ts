import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { DatabaseSync } from 'node:sqlite';
import type { Clock } from '../clock.js';
import type { Credentials, NotConfigured } from '../config/credentials.js';
import { resolveTimeZone } from '../config/timezone.js';
import { listSystems } from '../db/state.js';
import type { Transport } from '../http/client.js';
import { PvoutputError } from '../http/errors.js';
import { log } from '../log.js';
import type { SystemInfo } from '../parse/system.js';
import { createStoreContext } from '../session.js';
import type { StoreContext } from '../store/context.js';
import type { Meta } from '../store/meta.js';
import { getSystemInfo, storedSystemInfo } from '../store/systemInfo.js';
import { dataResult, errorResult, SETUP_COMMAND } from './format.js';
import { registerTools } from './tools.js';

export interface ServerDeps {
  creds: Credentials | NotConfigured;
  stateDb: DatabaseSync;
  cacheDb: DatabaseSync;
  clock: Clock;
  transport?: Transport;
  reserve?: number;
  version: string;
}

export interface SystemDetails {
  info: SystemInfo;
  tz: string;
  meta: Meta;
}

const NOT_CONFIGURED = `PVOutput is not set up for this server. Run \`${SETUP_COMMAND}\` in a terminal, or set PVOUTPUT_API_KEY and PVOUTPUT_SYSTEM_ID.`;

function tzRequired(): string {
  return `PVOutput did not return a time zone for this system. Run \`${SETUP_COMMAND}\` to set one, or set PVOUTPUT_TZ (for example Australia/Sydney).`;
}

function tzInvalid(zone: string): string {
  return `The time zone override "${zone}" is not a valid IANA time zone. Run \`${SETUP_COMMAND}\` again, or fix PVOUTPUT_TZ.`;
}

export function createServer(deps: ServerDeps): McpServer {
  const server = new McpServer({ name: 'pvoutput', version: deps.version });
  let ctx: StoreContext | null = null;

  function context(creds: Credentials): StoreContext {
    ctx ??= createStoreContext({
      apiKey: creds.apiKey(),
      systemId: creds.systemId,
      stateDb: deps.stateDb,
      cacheDb: deps.cacheDb,
      clock: deps.clock,
      tz: 'UTC',
      transport: deps.transport,
      reserve: deps.reserve,
    });
    return ctx;
  }

  function override(creds: Credentials): string | null {
    if (creds.source === 'env') return creds.tzOverride;
    return listSystems(deps.stateDb).find((s) => s.systemId === creds.systemId)?.tzOverride ?? null;
  }

  async function withContext(fn: (ctx: StoreContext, system: SystemDetails) => Promise<CallToolResult>): Promise<CallToolResult> {
    const creds = deps.creds;
    if ('error' in creds) return errorResult(NOT_CONFIGURED);
    try {
      const zoneOverride = override(creds);
      const base = context(creds);
      const known = resolveTimeZone(storedSystemInfo(base), zoneOverride);
      const { info, meta } = await getSystemInfo({ ...base, tz: typeof known === 'string' ? known : 'UTC' });
      const tz = resolveTimeZone(info, zoneOverride);
      if (typeof tz !== 'string' && tz.error === 'tz_invalid') return errorResult(tzInvalid(zoneOverride!));
      if (info === null) {
        meta.warnings.push('the system details are needed before any data can be fetched; times are in UTC');
        return dataResult(null, meta);
      }
      if (typeof tz !== 'string') return errorResult(tzRequired());
      return await fn({ ...base, tz }, { info, tz, meta });
    } catch (e) {
      if (e instanceof PvoutputError && e.code === 'unauthorized') return errorResult(`${e.message} Run \`${SETUP_COMMAND}\` again to fix it.`);
      if (e instanceof RangeError) return errorResult(e.message);
      log('error', `tool call failed: ${e instanceof Error ? e.name : 'unknown error'}`);
      return errorResult('The PVOutput MCP server hit an internal error.');
    }
  }

  registerTools(server, withContext);
  return server;
}

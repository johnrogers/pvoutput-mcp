import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { systemClock } from './clock.js';
import { reserveFromEnv, resolveCredentials, systemArg } from './config/credentials.js';
import { keyringStore } from './config/secretStore.js';
import { CACHE_DB_FILE, openCacheDb } from './db/cache.js';
import { openStateDb, STATE_DB_FILE } from './db/state.js';
import { log } from './log.js';
import { cacheDir, stateDir } from './paths.js';
import { createServer } from './server/server.js';
import { runCacheClear } from './cli/cacheClear.js';
import { createIo } from './cli/prompt.js';
import { detectInstallKind, spawnRunner, which } from './cli/register.js';
import { runSetup } from './cli/setup.js';

const USAGE = `Usage:
  pvoutput-mcp                               Run the MCP server over stdio, with PVOUTPUT_API_KEY and PVOUTPUT_SYSTEM_ID
  pvoutput-mcp --system <id>                 Run the MCP server for a system saved by setup
  pvoutput-mcp setup                         Save a system's API key and register the server with Claude Code or Codex
  pvoutput-mcp cache clear [--system <id>]   Delete cached PVOutput data (rate-limit state is kept)
  pvoutput-mcp --version`;

function version(): string {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  return pkg.version;
}

const openState = () => openStateDb(join(stateDir(), STATE_DB_FILE));
const openCache = () => openCacheDb(join(cacheDir(), CACHE_DB_FILE));

async function serve(argv: string[]): Promise<number | null> {
  const creds = resolveCredentials(argv, process.env, keyringStore());
  if ('error' in creds) {
    const system = systemArg(argv);
    log('warn', system === null ? 'no credentials configured; tools will ask for setup' : `no API key stored for system ${system}; tools will ask for setup`);
  }
  const server = createServer({
    creds,
    stateDb: openState(),
    cacheDb: openCache(),
    clock: systemClock,
    reserve: reserveFromEnv(process.env),
    version: version(),
  });
  await server.connect(new StdioServerTransport());
  return null;
}

async function setup(): Promise<number> {
  const io = createIo(process.stdin, process.stdout);
  const scriptPath = fileURLToPath(new URL('./cli.js', import.meta.url));
  try {
    return await runSetup(io, {
      secrets: keyringStore(),
      stateDb: openState(),
      cacheDb: openCache(),
      clock: systemClock,
      which: (cmd) => which(cmd),
      run: spawnRunner(),
      version: version(),
      installKind: detectInstallKind(scriptPath),
      execPath: process.execPath,
      scriptPath,
      platform: process.platform,
      env: process.env,
      reserve: reserveFromEnv(process.env),
    });
  } catch (e) {
    io.out(e instanceof Error && e.message === 'Setup was cancelled.' ? e.message : 'Setup failed unexpectedly.');
    return 1;
  } finally {
    io.close();
  }
}

export async function main(argv: string[]): Promise<number | null> {
  const [command, ...rest] = argv;
  if (command === undefined || (command === '--system' && rest.length === 1 && /^\d+$/.test(rest[0]!))) return serve(argv);
  if (command === 'setup' && rest.length === 0) return setup();
  if (command === 'cache' && rest[0] === 'clear') {
    return runCacheClear(rest.slice(1), { cacheDb: openCache(), out: (text) => process.stdout.write(`${text}\n`) });
  }
  if (command === '--version') {
    process.stdout.write(`${version()}\n`);
    return 0;
  }
  if (command === '--help' || command === '-h') {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  process.stderr.write(`${USAGE}\n`);
  return 2;
}

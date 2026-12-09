import type { DatabaseSync } from 'node:sqlite';
import type { Clock } from '../clock.js';
import type { SecretStore } from '../config/secretStore.js';
import { isValidTimeZone } from '../config/timezone.js';
import { listSystems, saveSystem } from '../db/state.js';
import type { Transport } from '../http/client.js';
import { PvoutputError } from '../http/errors.js';
import { log } from '../log.js';
import type { SystemInfo } from '../parse/system.js';
import { createStoreContext } from '../session.js';
import { getSystemInfo } from '../store/systemInfo.js';
import type { Io } from './prompt.js';
import {
  CLIENT_LABELS,
  type ClientName,
  type InstallKind,
  lookupArgs,
  registrationArgs,
  removeArgs,
  type Runner,
  serverCommand,
  serverName,
  strippedEnv,
} from './register.js';

export interface SetupDeps {
  secrets: SecretStore;
  stateDb: DatabaseSync;
  cacheDb: DatabaseSync;
  transport?: Transport;
  clock: Clock;
  which: (cmd: string) => string | null;
  run: Runner;
  version: string;
  installKind: InstallKind;
  execPath: string;
  scriptPath: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  reserve?: number;
}

const MAX_ATTEMPTS = 3;
const SYSTEM_ID = /^\d+$/;
const API_KEY = /^[\x21-\x7e]{16,}$/;

const ENV_FALLBACK = [
  'Nothing was saved. Instead, start the server with the environment variables PVOUTPUT_API_KEY and PVOUTPUT_SYSTEM_ID (and PVOUTPUT_TZ if needed);',
  'see "Environment variables" in the README. They are stored in plain text, so use a dedicated read-only key.',
].join('\n');

const NO_SECRET_STORE = `No persistent secret store is available on this machine (on Linux, setup needs a Secret Service such as gnome-keyring or KWallet).\n${ENV_FALLBACK}`;

const SAVE_FAILED = `Could not save the API key to the system secret store (it may be locked, or access was denied).\n${ENV_FALLBACK}`;

export const KEY_INSTRUCTIONS =
  'Log in to pvoutput.org and open Settings (https://pvoutput.org/account.jsp). Under API Settings, set API Access to Enabled, generate a read-only key, and click Save. Your System Id is listed on the same page under Registered Systems.';

const CANCELLED = 'Setup was cancelled.';

const UNAUTHORIZED_HELP = [
  'PVOutput rejected that System Id and API key (HTTP 401). The usual causes:',
  '  - API access is not enabled on PVOutput\'s Settings page;',
  '  - the key was created but Save was not clicked afterwards;',
  '  - the key belongs to another system (each System Id needs its own account\'s key).',
  'Please enter them again.',
].join('\n');

async function askUntil(io: Io, question: string, valid: (s: string) => boolean, help: string, hidden = false): Promise<string> {
  for (;;) {
    const answer = hidden ? await io.askHidden(question) : await io.ask(question);
    if (valid(answer)) return answer;
    io.out(help);
  }
}

function describeSystem(info: SystemInfo): string[] {
  const size = info.system_size_w === null ? 'unknown size' : `${(info.system_size_w / 1000).toFixed(2)} kW`;
  const donor = info.donor === null ? 'unknown' : info.donor ? 'yes' : 'no';
  return [
    `Found: ${info.name ?? '(no name)'}`,
    `  Size: ${size}`,
    `  Inverter: ${info.inverter_brand ?? 'unknown'}`,
    `  Time zone: ${info.timeZone ?? '(blank)'}`,
    `  Donor: ${donor}`,
  ];
}

function displayCommand(parts: string[]): string {
  return parts.map((p) => (/\s/.test(p) ? JSON.stringify(p) : p)).join(' ');
}

async function validate(io: Io, deps: SetupDeps): Promise<{ systemId: string; apiKey: string; info: SystemInfo } | number> {
  const hostZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const systemId = await askUntil(io, 'PVOutput System Id: ', (s) => SYSTEM_ID.test(s), 'The System Id is a number; PVOutput shows it on the Settings page.');
    const apiKey = await askUntil(
      io,
      'PVOutput read-only API key: ',
      (s) => API_KEY.test(s),
      'That does not look like a PVOutput API key (it is 40 characters, from the Settings page). Try again.',
      true,
    );
    const ctx = createStoreContext({
      apiKey,
      systemId,
      stateDb: deps.stateDb,
      cacheDb: deps.cacheDb,
      clock: deps.clock,
      tz: hostZone,
      transport: deps.transport,
      reserve: deps.reserve,
    });
    try {
      const { info, meta } = await getSystemInfo(ctx, { refresh: true });
      if (info !== null && !meta.stale) return { systemId, apiKey, info };
      io.out(`Could not read the system details from PVOutput. ${meta.warnings.join('. ')}`);
      return 1;
    } catch (e) {
      if (e instanceof PvoutputError && e.code === 'unauthorized') {
        io.out(UNAUTHORIZED_HELP);
        continue;
      }
      throw e;
    }
  }
  io.out(`Giving up after ${MAX_ATTEMPTS} attempts.`);
  return 1;
}

async function register(io: Io, deps: SetupDeps, client: ClientName, path: string, name: string, systemId: string): Promise<void> {
  const label = CLIENT_LABELS[client];
  if (!(await io.confirm(`Register the server with ${label} as "${name}"?`))) return;
  const env = strippedEnv(deps.env);
  const exists = (await deps.run(path, lookupArgs(client, name), env)).code === 0;
  if (exists) {
    if (!(await io.confirm(`"${name}" is already registered in ${label}. Replace it?`))) {
      io.out(`Left the existing "${name}" registration in ${label} unchanged.`);
      return;
    }
    if ((await deps.run(path, removeArgs(client, name), env)).code !== 0) {
      const add = registrationArgs(client, { ...deps, name, systemId });
      io.out(`${label} could not remove the existing "${name}" (it may be registered in another scope). To replace it, run:`);
      io.out(`  ${displayCommand([client, 'mcp', 'remove', name])}`);
      io.out(`  ${displayCommand([client, ...add])}`);
      return;
    }
  }
  const args = registrationArgs(client, { ...deps, name, systemId });
  const { code } = await deps.run(path, args, env);
  if (code === 0) io.out(`Registered "${name}" with ${label}.`);
  else io.out(`${label} could not register the server. Run this yourself:\n  ${displayCommand([client, ...args])}`);
}

export async function runSetup(io: Io, deps: SetupDeps): Promise<number> {
  try {
    return await setup(io, deps);
  } catch (e) {
    return reportSetupFailure(io, e);
  }
}

export function reportSetupFailure(io: Io, e: unknown): number {
  if (e instanceof Error && e.message === CANCELLED) {
    io.out(CANCELLED);
  } else {
    log('error', `setup failed: ${e instanceof Error ? e.name : 'unknown error'}`);
    io.out('Setup failed unexpectedly.');
  }
  return 1;
}

async function setup(io: Io, deps: SetupDeps): Promise<number> {
  io.out(
    `Set up the PVOutput MCP server. You need your PVOutput System Id and an API key. ${KEY_INSTRUCTIONS} A read-only key is recommended because this server never writes.`,
  );
  if (!deps.secrets.isPersistent()) {
    io.out(NO_SECRET_STORE);
    return 1;
  }
  const found = await validate(io, deps);
  if (typeof found === 'number') return found;
  const { systemId, apiKey, info } = found;
  for (const line of describeSystem(info)) io.out(line);

  const existing = listSystems(deps.stateDb).find((s) => s.systemId === systemId);
  let tzOverride = existing?.tzOverride ?? null;
  if (info.timeZone === null) {
    io.out('PVOutput did not return a time zone for this system, so one is needed to work out "today".');
    tzOverride = await askUntil(
      io,
      'Time zone (IANA name, for example Australia/Sydney): ',
      isValidTimeZone,
      'That is not a valid time zone. Use an IANA name such as Europe/London or America/New_York.',
    );
  }

  try {
    deps.secrets.set(systemId, apiKey);
  } catch {
    io.out(deps.platform === 'linux' ? NO_SECRET_STORE : SAVE_FAILED);
    return 1;
  }
  saveSystem(deps.stateDb, { systemId, tzOverride, addedAtMs: deps.clock() });
  io.out(`Saved the API key for system ${systemId} in the system secret store.`);

  const isFirst = listSystems(deps.stateDb)[0]?.systemId === systemId;
  const name = serverName(systemId, isFirst);
  for (const client of ['claude', 'codex'] as const) {
    const path = deps.which(client);
    if (path !== null) await register(io, deps, client, path, name, systemId);
  }

  io.out('');
  io.out('For Cursor, Claude Desktop and VS Code, add the server by hand: see "Manual registration" in the README. The command is:');
  io.out(`  ${displayCommand(serverCommand({ ...deps, systemId }))}`);
  return 0;
}

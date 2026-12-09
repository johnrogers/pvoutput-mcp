import type { SecretStore } from './secretStore.js';

export interface Credentials {
  systemId: string;
  source: 'env' | 'store';
  tzOverride: string | null;
  // A function so the key never shows up when the object is serialised or inspected.
  apiKey: () => string;
}

export type NotConfigured = { error: 'not_configured' };

export function systemArg(argv: readonly string[]): string | null {
  const i = argv.indexOf('--system');
  return i === -1 ? null : (argv[i + 1] ?? '');
}

export function resolveCredentials(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  secrets: SecretStore,
): Credentials | NotConfigured {
  const system = systemArg(argv);
  if (system !== null) {
    if (!/^\d+$/.test(system)) return { error: 'not_configured' };
    let key: string | null;
    try {
      key = secrets.get(system);
    } catch {
      key = null;
    }
    if (!key) return { error: 'not_configured' };
    return { systemId: system, source: 'store', tzOverride: null, apiKey: () => key };
  }
  const key = env.PVOUTPUT_API_KEY;
  const systemId = env.PVOUTPUT_SYSTEM_ID;
  if (!key || !systemId || !/^\d+$/.test(systemId)) return { error: 'not_configured' };
  return { systemId, source: 'env', tzOverride: env.PVOUTPUT_TZ || null, apiKey: () => key };
}

export function reserveFromEnv(env: Record<string, string | undefined>): number | undefined {
  const raw = env.PVOUTPUT_RESERVE;
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return undefined;
  return Number(raw.trim());
}

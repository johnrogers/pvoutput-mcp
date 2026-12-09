import { createRequire } from 'node:module';

export const KEYRING_SERVICE = 'pvoutput-mcp';
const PROBE_ACCOUNT = 'pvoutput-mcp-probe';

export interface SecretStore {
  get(systemId: string): string | null;
  set(systemId: string, key: string): void;
  delete(systemId: string): void;
  isPersistent(): boolean;
}

export interface KeyringEntry {
  getPassword(): string | null;
  setPassword(password: string): void;
  deletePassword(): boolean;
}

export type EntryFactory = (account: string) => KeyringEntry;

function nativeEntry(platform: NodeJS.Platform): EntryFactory {
  return (account) => {
    const { Entry } = createRequire(import.meta.url)('@napi-rs/keyring') as typeof import('@napi-rs/keyring');
    // Pinned so a headless Linux box fails instead of falling back to the in-memory kernel keyring.
    const options = platform === 'linux' ? { linux: { store: 'secret-service' as const } } : undefined;
    return new Entry(KEYRING_SERVICE, account, options);
  };
}

export function keyringStore(opts: { platform?: NodeJS.Platform; entry?: EntryFactory } = {}): SecretStore {
  const platform = opts.platform ?? process.platform;
  const entry = opts.entry ?? nativeEntry(platform);
  return {
    get: (systemId) => entry(systemId).getPassword(),
    set: (systemId, key) => entry(systemId).setPassword(key),
    delete: (systemId) => {
      entry(systemId).deletePassword();
    },
    isPersistent: () => {
      if (platform !== 'linux') return true;
      try {
        entry(PROBE_ACCOUNT).getPassword();
        return true;
      } catch {
        return false;
      }
    },
  };
}

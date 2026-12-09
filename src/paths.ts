import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const APP = 'pvoutput-mcp';

type Env = Record<string, string | undefined>;

function xdg(value: string | undefined, fallback: string): string {
  return value !== undefined && isAbsolute(value) ? value : fallback;
}

export function stateDir(env: Env = process.env, platform: string = process.platform, home: string = homedir()): string {
  if (env.PVOUTPUT_MCP_STATE_DIR) return env.PVOUTPUT_MCP_STATE_DIR;
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', APP);
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), APP);
  return join(xdg(env.XDG_STATE_HOME, join(home, '.local', 'state')), APP);
}

export function cacheDir(env: Env = process.env, platform: string = process.platform, home: string = homedir()): string {
  if (env.PVOUTPUT_MCP_CACHE_DIR) return env.PVOUTPUT_MCP_CACHE_DIR;
  if (platform === 'darwin') return join(home, 'Library', 'Caches', APP);
  if (platform === 'win32') return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), APP);
  return join(xdg(env.XDG_CACHE_HOME, join(home, '.cache')), APP);
}

import { execFileSync, spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export type ClientName = 'claude' | 'codex';
export type InstallKind = 'npm' | 'local';

export const CLIENT_LABELS: Record<ClientName, string> = { claude: 'Claude Code', codex: 'Codex' };

export interface CommandOpts {
  systemId: string;
  installKind: InstallKind;
  version: string;
  execPath: string;
  scriptPath: string;
  platform: NodeJS.Platform;
}

export function serverCommand(opts: CommandOpts): string[] {
  const command =
    opts.installKind === 'npm'
      ? ['npx', '-y', `pvoutput-mcp@${opts.version}`, '--system', opts.systemId]
      : [opts.execPath, opts.scriptPath, '--system', opts.systemId];
  return opts.platform === 'win32' ? ['cmd', '/c', ...command] : command;
}

export function registrationArgs(client: ClientName, opts: CommandOpts & { name: string }): string[] {
  const scope = client === 'claude' ? ['--scope', 'user'] : [];
  return ['mcp', 'add', ...scope, opts.name, '--', ...serverCommand(opts)];
}

export function lookupArgs(_client: ClientName, name: string): string[] {
  return ['mcp', 'get', name];
}

export function removeArgs(client: ClientName, name: string): string[] {
  return client === 'claude' ? ['mcp', 'remove', '--scope', 'user', name] : ['mcp', 'remove', name];
}

export function serverName(systemId: string, isFirst: boolean): string {
  return isFirst ? 'pvoutput' : `pvoutput-${systemId}`;
}

export function strippedEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('PVOUTPUT_')));
}

export function detectInstallKind(scriptPath: string): InstallKind {
  return /[\\/](node_modules|_npx)[\\/]/.test(scriptPath) ? 'npm' : 'local';
}

export function nodeVersion(path: string): string | null {
  try {
    return execFileSync(path, ['--version'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

function meetsMinimumNode(version: string | null): boolean {
  const match = /^v(\d+)\.(\d+)\./.exec(version ?? '');
  if (match === null) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > 22 || (major === 22 && minor >= 13);
}

// process.execPath is the resolved binary (on Homebrew a versioned Cellar path that disappears on upgrade),
// so register the stable PATH entry instead, unresolved, when it is new enough to run the server.
export function preferredNodePath(
  execPath: string,
  opts: { env: NodeJS.ProcessEnv; platform: NodeJS.Platform; probe?: (path: string) => string | null },
): string {
  const onPath = which('node', opts.env, opts.platform);
  if (onPath === null) return execPath;
  const absolute = resolve(onPath);
  return meetsMinimumNode((opts.probe ?? nodeVersion)(absolute)) ? absolute : execPath;
}

export type Runner = (cmd: string, args: string[], env: NodeJS.ProcessEnv) => Promise<{ code: number }>;

function quoteForCmd(arg: string): string {
  return `"${arg.replaceAll('"', '""')}"`;
}

export function spawnRunner(platform: NodeJS.Platform = process.platform): Runner {
  return (cmd, args, env) =>
    new Promise((resolve) => {
      // Windows can only start .cmd/.bat shims (how npm installs claude and codex) through the shell.
      const viaShell = platform === 'win32' && /\.(cmd|bat)$/i.test(cmd);
      const child = viaShell
        ? spawn(quoteForCmd(cmd), args.map(quoteForCmd), { env, stdio: 'ignore', shell: true })
        : spawn(cmd, args, { env, stdio: 'ignore' });
      child.on('error', () => resolve({ code: -1 }));
      child.on('close', (code) => resolve({ code: code ?? -1 }));
    });
}

export function which(cmd: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const windows = platform === 'win32';
  const dirs = (env.PATH ?? env.Path ?? '').split(windows ? ';' : ':').filter(Boolean);
  const exts = windows ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, cmd + ext);
      try {
        if (!statSync(candidate).isFile()) continue;
        if (!windows) accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {}
    }
  }
  return null;
}

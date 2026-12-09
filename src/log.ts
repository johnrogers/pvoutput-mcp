export type LogLevel = 'info' | 'warn' | 'error';

export function log(level: LogLevel, msg: string): void {
  process.stderr.write(`pvoutput-mcp ${level}: ${msg}\n`);
}

#!/usr/bin/env node
// node:sqlite warns when it loads, and static imports load before any code runs: install the filter, then import.
process.removeAllListeners('warning');
process.on('warning', (warning) => {
  if (warning.name === 'ExperimentalWarning' && /SQLite/i.test(warning.message)) return;
  process.stderr.write(`${warning.name}: ${warning.message}\n`);
});

const { main } = await import('./main.js');
const code = await main(process.argv.slice(2));
if (code !== null) process.exitCode = code;

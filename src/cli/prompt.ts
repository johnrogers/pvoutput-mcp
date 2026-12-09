import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

export interface Io {
  ask(question: string): Promise<string>;
  askHidden(question: string): Promise<string>;
  confirm(question: string): Promise<boolean>;
  out(text: string): void;
}

export function createIo(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  opts: { terminal?: boolean } = {},
): Io & { close(): void } {
  let muted = false;
  // readline echoes typed characters through this sink; muting it hides the API key as it's typed.
  const sink = new Writable({
    write(chunk, _encoding, callback) {
      if (!muted) output.write(chunk);
      callback();
    },
  });
  const terminal = opts.terminal ?? (input as { isTTY?: boolean }).isTTY === true;
  const rl = createInterface({ input, output: sink, terminal });
  const buffered: string[] = [];
  const waiting: ((line: string | null) => void)[] = [];
  let closed = false;
  rl.on('line', (line) => {
    const waiter = waiting.shift();
    if (waiter) waiter(line);
    else buffered.push(line);
  });
  rl.on('close', () => {
    closed = true;
    for (const waiter of waiting.splice(0)) waiter(null);
  });
  rl.on('SIGINT', () => {
    output.write('\n');
    rl.close();
  });

  const nextLine = () =>
    new Promise<string | null>((resolve) => {
      if (buffered.length > 0) resolve(buffered.shift()!);
      else if (closed) resolve(null);
      else waiting.push(resolve);
    });

  async function read(question: string, hidden: boolean): Promise<string> {
    if (hidden) {
      output.write(question);
      muted = true;
    } else {
      rl.setPrompt(question);
      rl.prompt();
    }
    try {
      const line = await nextLine();
      if (line === null) throw new Error('Setup was cancelled.');
      return line.trim();
    } finally {
      if (hidden) {
        muted = false;
        output.write('\n');
      }
    }
  }

  return {
    ask: (q) => read(q, false),
    askHidden: (q) => read(q, true),
    confirm: async (q) => /^y(es)?$/i.test(await read(`${q} [y/N] `, false)),
    out: (text) => {
      output.write(`${text}\n`);
    },
    close: () => rl.close(),
  };
}

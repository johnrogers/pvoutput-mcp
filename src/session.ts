import type { DatabaseSync } from 'node:sqlite';
import { BudgetGate } from './budget/gate.js';
import type { Clock } from './clock.js';
import { keyId } from './db/state.js';
import { createHttpClient, type Transport } from './http/client.js';
import { createGatedClient } from './http/gatedClient.js';
import type { StoreContext } from './store/context.js';

export function createStoreContext(opts: {
  apiKey: string;
  systemId: string;
  stateDb: DatabaseSync;
  cacheDb: DatabaseSync;
  clock: Clock;
  tz: string;
  transport?: Transport;
  reserve?: number;
}): StoreContext {
  const http = createHttpClient({ apiKey: opts.apiKey, systemId: opts.systemId, transport: opts.transport });
  const kid = keyId(opts.stateDb, opts.apiKey);
  const gate = new BudgetGate({ db: opts.stateDb, keyId: kid, clock: opts.clock, reserve: opts.reserve });
  return { cache: opts.cacheDb, api: createGatedClient(http, gate), keyId: kid, systemId: opts.systemId, tz: opts.tz, clock: opts.clock };
}

// A small Nostr relay (NIP-01) for the records of this world and nothing else: who people are and whom they follow
// (packages/engine/extras/nostr/nostr.ts). It takes an event only if it is signed, is of kind 30078 and has a `d` that begins
// with `ws.lobby.`, keeps the newest at each address, drops those that have ended (NIP-40), and answers subscriptions
// with what it keeps and then with what comes in.
//
// It is for a world that wants a relay of its own beside the public ones, and for the tests and trials of the page,
// which must never write to a public relay. It keeps everything in one SQLite file, or in memory.

import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer, type WebSocket } from 'ws';
import { type NostrEvent, APP_KIND, EVENT_BYTES, PREFIX, address, expired, tag, verified } from '../../../packages/engine/extras/nostr/nostr.ts';

export interface RelayOptions {
  port: number;
  host?: string;
  /** The SQLite file, or `:memory:`. */
  file?: string;
  /** The most events it keeps. */
  most?: number;
}

interface Filter {
  ids?: string[];
  authors?: string[];
  kinds?: number[];
  since?: number;
  until?: number;
  limit?: number;
  [tag: `#${string}`]: string[] | undefined;
}

/** What one connection may do. */
const SUBSCRIPTIONS = 20;
const FILTERS = 10;
const MESSAGE_BYTES = 64 * 1024;
/** How many events a connection may send a second, with so many saved up. */
const EVENTS_PER_S = 10;
const EVENTS_BURST = 50;
/** The most a subscription is answered with from what is kept. */
const LIMIT = 1000;
/** How far ahead of now an event may be dated, in seconds. */
const AHEAD = 15 * 60;

function matches(event: NostrEvent, filter: Filter): boolean {
  if (filter.ids && !filter.ids.includes(event.id)) return false;
  if (filter.authors && !filter.authors.includes(event.pubkey)) return false;
  if (filter.kinds && !filter.kinds.includes(event.kind)) return false;
  if (filter.since !== undefined && event.created_at < filter.since) return false;
  if (filter.until !== undefined && event.created_at > filter.until) return false;
  for (const [key, values] of Object.entries(filter)) {
    if (!key.startsWith('#') || key.length !== 2 || !Array.isArray(values)) continue;
    if (!event.tags.some((one) => one[0] === key[1] && values.includes(one[1]))) return false;
  }
  return true;
}

function readFilter(value: unknown): Filter | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const filter = value as Filter;
  const strings = (list: unknown) => list === undefined || (Array.isArray(list) && list.length <= 1000 && list.every((one) => typeof one === 'string'));
  if (!strings(filter.ids) || !strings(filter.authors)) return undefined;
  if (filter.kinds !== undefined && !(Array.isArray(filter.kinds) && filter.kinds.every(Number.isSafeInteger))) return undefined;
  for (const [key, values] of Object.entries(filter)) if (key.startsWith('#') && !strings(values)) return undefined;
  return filter;
}

export class Relay {
  readonly #database: DatabaseSync;
  readonly #server: WebSocketServer;
  readonly #subscriptions = new Map<WebSocket, Map<string, Filter[]>>();
  readonly #most: number;
  readonly ready: Promise<number>;

  constructor({ port, host = '127.0.0.1', file = ':memory:', most = 100_000 }: RelayOptions) {
    this.#most = most;
    this.#database = new DatabaseSync(file);
    this.#database.exec(`CREATE TABLE IF NOT EXISTS events (
      address TEXT PRIMARY KEY, id TEXT UNIQUE, pubkey TEXT, kind INTEGER, created_at INTEGER, json TEXT)`);
    this.#database.exec('CREATE INDEX IF NOT EXISTS by_author ON events (pubkey)');
    this.#server = new WebSocketServer({ port, host, maxPayload: MESSAGE_BYTES });
    this.ready = new Promise((resolve, reject) => {
      this.#server.once('listening', () => resolve((this.#server.address() as { port: number }).port));
      this.#server.once('error', reject);
    });
    this.#server.on('connection', (socket) => this.#connected(socket));
  }

  /** How many events it keeps. */
  get count(): number {
    return Number((this.#database.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n);
  }

  close(): Promise<void> {
    for (const socket of this.#server.clients) socket.terminate();
    return new Promise((resolve) => this.#server.close(() => {
      this.#database.close();
      resolve();
    }));
  }

  #connected(socket: WebSocket): void {
    const subscriptions = new Map<string, Filter[]>();
    this.#subscriptions.set(socket, subscriptions);
    let tokens = EVENTS_BURST;
    let since = Date.now();
    socket.on('close', () => this.#subscriptions.delete(socket));
    socket.on('message', (data, binary) => {
      if (binary) return socket.close(1003, 'text only');
      let message: unknown;
      try {
        message = JSON.parse(data.toString());
      } catch {
        return this.#send(socket, ['NOTICE', 'invalid: not JSON']);
      }
      if (!Array.isArray(message) || typeof message[0] !== 'string') return this.#send(socket, ['NOTICE', 'invalid: not a message']);
      const [type, ...rest] = message as [string, ...unknown[]];
      if (type === 'EVENT') {
        const now = Date.now();
        tokens = Math.min(EVENTS_BURST, tokens + ((now - since) / 1000) * EVENTS_PER_S);
        since = now;
        const event = rest[0] as NostrEvent;
        if (tokens < 1) return this.#send(socket, ['OK', event?.id ?? '', false, 'rate-limited: slow down']);
        tokens -= 1;
        const [accepted, why] = this.#take(event);
        this.#send(socket, ['OK', typeof event?.id === 'string' ? event.id : '', accepted, why]);
      } else if (type === 'REQ') {
        const [name, ...raw] = rest;
        if (typeof name !== 'string' || name.length > 64) return this.#send(socket, ['NOTICE', 'invalid: subscription name']);
        const filters = raw.slice(0, FILTERS).map(readFilter);
        if (filters.some((filter) => !filter)) return this.#send(socket, ['CLOSED', name, 'invalid: filter']);
        if (!subscriptions.has(name) && subscriptions.size >= SUBSCRIPTIONS) return this.#send(socket, ['CLOSED', name, 'error: too many subscriptions']);
        subscriptions.set(name, filters as Filter[]);
        for (const event of this.#query(filters as Filter[])) this.#send(socket, ['EVENT', name, event]);
        this.#send(socket, ['EOSE', name]);
      } else if (type === 'CLOSE') {
        if (typeof rest[0] === 'string') subscriptions.delete(rest[0]);
      }
    });
  }

  /** Keeps an event if it is one this relay takes, and tells whoever subscribed. */
  #take(event: unknown): [boolean, string] {
    if (JSON.stringify(event ?? null).length > EVENT_BYTES) return [false, 'invalid: too large'];
    if (!verified(event)) return [false, 'invalid: bad id or signature'];
    if (event.kind !== APP_KIND || !(tag(event, 'd') ?? '').startsWith(PREFIX)) return [false, 'blocked: this relay keeps the records of lobby.ws only'];
    if (event.created_at > Date.now() / 1000 + AHEAD) return [false, 'invalid: from the future'];
    if (expired(event)) return [false, 'invalid: expired'];
    const at = address(event);
    const kept = this.#database.prepare('SELECT id, created_at FROM events WHERE address = ?').get(at) as { id: string; created_at: number } | undefined;
    if (kept?.id === event.id) return [true, 'duplicate: have it'];
    if (kept && (kept.created_at > event.created_at || (kept.created_at === event.created_at && kept.id < event.id))) {
      return [true, 'duplicate: have a newer one'];
    }
    if (!kept && this.count >= this.#most) return [false, 'error: full'];
    this.#database.prepare('INSERT OR REPLACE INTO events (address, id, pubkey, kind, created_at, json) VALUES (?, ?, ?, ?, ?, ?)')
      .run(at, event.id, event.pubkey, event.kind, event.created_at, JSON.stringify(event));
    for (const [socket, subscriptions] of this.#subscriptions) {
      for (const [name, filters] of subscriptions) {
        if (filters.some((filter) => matches(event, filter))) this.#send(socket, ['EVENT', name, event]);
      }
    }
    return [true, ''];
  }

  #query(filters: Filter[]): NostrEvent[] {
    const found = new Map<string, NostrEvent>();
    for (const filter of filters) {
      const rows = filter.authors?.length
        ? this.#database.prepare(`SELECT json FROM events WHERE pubkey IN (${filter.authors.map(() => '?').join(',')}) ORDER BY created_at DESC`).all(...filter.authors)
        : this.#database.prepare('SELECT json FROM events ORDER BY created_at DESC').all();
      let count = 0;
      const limit = Math.min(filter.limit ?? LIMIT, LIMIT);
      for (const { json } of rows as { json: string }[]) {
        if (count >= limit) break;
        const event = JSON.parse(json) as NostrEvent;
        if (expired(event) || !matches(event, filter)) continue;
        found.set(event.id, event);
        count += 1;
      }
    }
    return [...found.values()];
  }

  #send(socket: WebSocket, message: unknown[]): void {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  }
}

/** The command: `mv-relay [--port 7702] [--host 127.0.0.1] [--db relay.db]`. */
export async function main(args: string[]): Promise<number> {
  const value = (name: string) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  if (args.includes('--help')) {
    console.log('mv-relay [--port 7702] [--host 127.0.0.1] [--db <file>]\nKeeps the records of lobby.ws, and nothing else, in a SQLite file or in memory.');
    return 0;
  }
  const relay = new Relay({ port: Number(value('--port') ?? 7702), host: value('--host'), file: value('--db') });
  const port = await relay.ready;
  console.log(`mv-relay listening on ws://${value('--host') ?? '127.0.0.1'}:${port}`);
  await new Promise<void>((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
  await relay.close();
  return 0;
}

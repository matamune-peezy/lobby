// The relays an account's records are kept at (NIP-01): a WebSocket to each, the subscriptions that are asked of all of
// them, and the account's own records, which every relay is given again where it lacks them. A relay may lose what it
// was given, refuse it or go away, and the others are enough.
//
// Nothing that arrives is believed: every event is checked (`verified` in ./nostr) before anybody hears of it, each once
// whichever relay sent it. Runs in a page and in Node, which both have `WebSocket`.

import { type NostrEvent, address, newer, verified } from './nostr';

export interface Filter {
  ids?: string[];
  authors?: string[];
  kinds?: number[];
  '#d'?: string[];
  '#p'?: string[];
  '#t'?: string[];
  since?: number;
  limit?: number;
}

export interface RelayStatus {
  url: string;
  state: 'connecting' | 'open' | 'closed';
  /** Why the relay last refused one of the account's records, if it did. */
  refused?: string;
}

/** How long to wait before a relay is connected to again, at first and at most, in milliseconds. */
const RETRY_MS = [2_000, 60_000] as const;
/** How many records go to one relay at a time, and how often, in milliseconds: a relay cuts off a flood. */
const SEND_BATCH = 10;
const SEND_EVERY_MS = 250;
/** The most events that are remembered as heard, so that each is checked once. */
const HEARD = 20_000;
/** The largest message that is read, in bytes. */
const MESSAGE_BYTES = 64 * 1024;
/** The most authors in one filter: relays refuse longer lists. */
const AUTHORS = 500;

/** The subscription whose end of stored events says that a relay has told all it has of the account. */
export const MINE = 'mine';

class Relay {
  socket?: WebSocket;
  state: RelayStatus['state'] = 'closed';
  refused?: string;
  retryMs: number = RETRY_MS[0];
  timer?: ReturnType<typeof setTimeout>;
  /** The ids it is known to have. */
  readonly has = new Set<string>();
  readonly queue: string[] = [];
  readonly url: string;

  constructor(url: string) {
    this.url = url;
  }
}

export class NostrRelays {
  readonly #relays: Relay[];
  readonly #watched = new Map<string, Filter[]>();
  /** The account's records, the newest at each address. */
  readonly #own = new Map<string, NostrEvent>();
  readonly #heard = new Set<string>();
  readonly #pump: ReturnType<typeof setInterval>;
  #closed = false;
  readonly heard: (event: NostrEvent) => void;
  readonly changed: () => void;

  constructor(urls: readonly string[], heard: (event: NostrEvent) => void, changed: () => void = () => {}) {
    this.heard = heard;
    this.changed = changed;
    this.#relays = [...new Set(urls)].filter((url) => /^wss?:\/\//.test(url)).map((url) => new Relay(url));
    for (const relay of this.#relays) this.#connect(relay);
    this.#pump = setInterval(() => this.#send(), SEND_EVERY_MS);
  }

  get count(): number {
    return this.#relays.length;
  }

  status(): RelayStatus[] {
    return this.#relays.map(({ url, state, refused }) => ({ url, state, refused }));
  }

  /** Asks every relay for what matches these filters, from now on, in place of what was asked under this name; none stops asking. */
  watch(name: string, filters: Filter[] | null): void {
    const split = filters?.flatMap((filter) => {
      if (!filter.authors || filter.authors.length <= AUTHORS) return [filter];
      const parts: Filter[] = [];
      for (let at = 0; at < filter.authors.length; at += AUTHORS) parts.push({ ...filter, authors: filter.authors.slice(at, at + AUTHORS) });
      return parts;
    }).filter((filter) => !filter.authors || filter.authors.length > 0);
    const before = this.#watched.get(name);
    if (split?.length) this.#watched.set(name, split);
    else this.#watched.delete(name);
    for (const relay of this.#relays) {
      if (relay.state !== 'open') continue;
      if (split?.length) this.#write(relay, ['REQ', name, ...split]);
      else if (before) this.#write(relay, ['CLOSE', name]);
    }
  }

  /** Gives every relay one of the account's records, now or when it can take it, and again to one that lost it. */
  publish(event: NostrEvent): void {
    const at = address(event);
    const known = this.#own.get(at);
    if (known && !newer(event, known)) return;
    this.#own.set(at, event);
    this.#heard.add(event.id);
    for (const relay of this.#relays) if (relay.state === 'open') relay.queue.push(JSON.stringify(['EVENT', event]));
  }

  /** Records of the account that were kept from before: they are given to every relay that lacks them. */
  keep(events: Iterable<NostrEvent>): void {
    for (const event of events) {
      const known = this.#own.get(address(event));
      if (!known || newer(event, known)) this.#own.set(address(event), event);
      this.#heard.add(event.id);
    }
  }

  close(): void {
    this.#closed = true;
    clearInterval(this.#pump);
    for (const relay of this.#relays) {
      clearTimeout(relay.timer);
      relay.socket?.close();
    }
  }

  #connect(relay: Relay): void {
    if (this.#closed) return;
    let socket: WebSocket;
    try {
      socket = new WebSocket(relay.url);
      // A relay the page's policy refuses: closed at once (3), and in Chromium without a word.
      if (socket.readyState === 3) throw new Error('refused');
    } catch {
      return this.#retry(relay);
    }
    relay.socket = socket;
    relay.state = 'connecting';
    relay.has.clear();
    relay.queue.length = 0;
    socket.onopen = () => {
      relay.state = 'open';
      relay.retryMs = RETRY_MS[0];
      for (const [name, filters] of this.#watched) this.#write(relay, ['REQ', name, ...filters]);
      this.changed();
    };
    socket.onmessage = (message) => {
      if (typeof message.data === 'string' && message.data.length <= MESSAGE_BYTES) this.#read(relay, message.data);
    };
    socket.onclose = () => {
      if (relay.socket !== socket) return;
      relay.socket = undefined;
      relay.state = 'closed';
      this.changed();
      this.#retry(relay);
    };
    socket.onerror = () => socket.close();
  }

  #retry(relay: Relay): void {
    if (this.#closed) return;
    clearTimeout(relay.timer);
    relay.timer = setTimeout(() => this.#connect(relay), relay.retryMs * (0.75 + Math.random() / 2));
    relay.retryMs = Math.min(relay.retryMs * 2, RETRY_MS[1]);
  }

  #read(relay: Relay, data: string): void {
    let message: unknown;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (!Array.isArray(message)) return;
    const [type] = message;
    if (type === 'EVENT') {
      const event = message[2] as NostrEvent | undefined;
      const id = typeof event?.id === 'string' ? event.id : undefined;
      if (!id) return;
      relay.has.add(id);
      if (this.#heard.has(id)) return;
      if (!verified(event)) return;
      if (this.#heard.size >= HEARD) this.#heard.clear();
      this.#heard.add(id);
      this.heard(event);
    } else if (type === 'EOSE' && message[1] === MINE) {
      // Everything it has of the account is in: whatever it lacks of the newest records goes to it now.
      for (const event of this.#own.values()) {
        if (!relay.has.has(event.id)) relay.queue.push(JSON.stringify(['EVENT', event]));
      }
    } else if (type === 'OK' && typeof message[1] === 'string') {
      if (message[2] === true) relay.has.add(message[1]);
      else if (typeof message[3] === 'string' && !message[3].startsWith('duplicate')) {
        relay.refused = message[3].slice(0, 200);
        this.changed();
      }
    }
  }

  #send(): void {
    for (const relay of this.#relays) {
      if (relay.state !== 'open') continue;
      for (const text of relay.queue.splice(0, SEND_BATCH)) relay.socket?.send(text);
    }
  }

  #write(relay: Relay, message: unknown[]): void {
    try {
      relay.socket?.send(JSON.stringify(message));
    } catch {
      relay.socket?.close();
    }
  }
}

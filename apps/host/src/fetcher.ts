// What makes the requests of a block's host half to the web, in a host in Node: the world's `Fetcher`
// (`packages/engine/systems/HostPrograms.ts`), which the gate around the program has already held to the
// limits of `packages/engine/sandbox/wire.ts` (`WIRE_NUMBERS` here).
//
// A program may ask any site, but only over HTTPS and only at a public address: never this machine, the
// home or office it stands in, or any other address the internet does not lead to. So the host name of
// each request is looked up here, every address it has is held to `isPublicAddress`, and the connection is
// made to one that passed and to nothing else, whatever the name says a moment later. A redirect is
// followed here too, at most `MAX_REDIRECTS` times, and each new place is held to the same rules.
//
// A host may keep secrets (`./secrets.ts`), each for one site. A program writes `{{NAME}}` where one is to
// go, in the URL, a header or the body, and it is put there only in a request to that very site; a request
// that names a secret of another site is not sent at all. Each value is taken out of every answer again,
// written back as `{{NAME}}`, so that the program never holds one, and none is written in an error.
//
// The host asks for the answer compressed, and inflates it as it comes, which stops the moment more than
// `MAX_FETCHED_BYTES` came, before or after inflating. No proxy is used, no cookie is kept and nothing is
// cached: each request is made afresh, on a connection of its own.

import { BlockList, isIP } from 'node:net';
import { lookup as lookupName } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { createBrotliDecompress, createGunzip, createInflate, constants as zlib } from 'node:zlib';
import type { Transform } from 'node:stream';

import type { FetchAnswer, FetchRequest, Fetcher } from '../../../packages/engine/systems/HostPrograms.ts';
import { messageOf } from './errors.ts';
import type { Secrets } from './secrets.ts';

/**
 * The limits of a request and its answer, as the wire between a program and its world has them
 * (packages/engine/sandbox/wire.ts), copied, since the host is built without the types of a browser that
 * file needs. A test holds the copies to the wire.
 */
export const WIRE_NUMBERS = {
  MAX_FETCHED_BYTES: 1024 * 1024,
  MAX_FETCH_HEADERS: 64,
  MAX_FETCH_HEADER_BYTES: 16384,
  MAX_FETCHED_URL_BYTES: 8192,
  FETCH_MS: 60_000,
  MAX_REDIRECTS: 5,
  MAX_TEXT_CHARS: 500,
  HEADER_NAME: /^[!#$%&'*+.^_`|~0-9a-z-]{1,128}$/,
  FETCH_METHODS: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as readonly string[],
  FORBIDDEN_HEADERS: [
    'accept-charset', 'accept-encoding', 'access-control-request-headers', 'access-control-request-method', 'connection', 'content-length',
    'cookie', 'cookie2', 'date', 'dnt', 'expect', 'host', 'keep-alive', 'origin', 'referer', 'set-cookie', 'te', 'trailer',
    'transfer-encoding', 'upgrade', 'user-agent', 'via',
  ] as readonly string[],
  FORBIDDEN_HEADER_STARTS: ['proxy-', 'sec-'] as readonly string[],
} as const;
const {
  MAX_FETCHED_BYTES, MAX_FETCH_HEADERS, MAX_FETCH_HEADER_BYTES, MAX_FETCHED_URL_BYTES, FETCH_MS, MAX_REDIRECTS, MAX_TEXT_CHARS, HEADER_NAME,
  FETCH_METHODS, FORBIDDEN_HEADERS, FORBIDDEN_HEADER_STARTS,
} = WIRE_NUMBERS;

/** What every request says it was made by. */
export const USER_AGENT = 'metaverse-block';

/** An address a name was found at, as `dns.lookup` gives it. */
export interface Address {
  address: string;
  family: number;
}

/** What a fetcher is made with. All of it may be left out. */
export interface FetcherOptions {
  /** The host's secrets, which a request may name. None if left out. */
  secrets?: Secrets;
  /** For a test: the addresses a host name is at, in place of the system's lookup. */
  resolve?: (host: string) => Promise<Address[]>;
  /** For a test: whether an address may be connected to, in place of `isPublicAddress`. */
  allow?: (address: string, family: number) => boolean;
  /** For a test: the certificates trusted in place of the system's, in PEM. */
  ca?: string | Buffer;
  /** For a test: how long a request with its redirects may take, in milliseconds. `FETCH_MS` if left out. */
  timeoutMs?: number;
}

// The addresses of IPv4 that the internet does not lead to: this network, the private ones, shared
// addresses of carriers, loopback, link-local, the protocol assignments, the three for documentation, the
// old relay of 6to4, the ones for benchmarks, multicast and the reserved ones up to broadcast.
const PRIVATE_V4 = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) {
  PRIVATE_V4.addSubnet(network, prefix, 'ipv4');
}

// The addresses of IPv6 that the internet does not lead to, of those inside 2000::/3 (everything outside it
// is refused anyway): the ones for documentation and benchmarks and the old overlay identifiers; and, for
// a reader of the list, the ranges outside it that are best known. The ranges that hold an address of IPv4
// are not here, since the list would hold that address to them: they are read in `isPublicAddress`. The
// two lists are kept apart for the same reason.
const PRIVATE_V6 = new BlockList();
for (const [network, prefix] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8], ['100::', 64], ['64:ff9b:1::', 48],
  ['2001:db8::', 32], ['2001:2::', 48], ['2001:10::', 28], ['3fff::', 20],
] as const) {
  PRIVATE_V6.addSubnet(network, prefix, 'ipv6');
}

/** The 16 bytes of an address of IPv6, or `undefined` for text that is none. A zone (`%eth0`) makes it none. */
function bytesOfV6(text: string): Uint8Array | undefined {
  if (isIP(text) !== 6) return undefined;
  // An address of IPv4 at the end is written as the two groups it is.
  const plain = text.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a: string, b: string, c: string, d: string) =>
    `${((Number(a) << 8) | Number(b)).toString(16)}:${((Number(c) << 8) | Number(d)).toString(16)}`);
  const groups = (part: string): number[] => (part === '' ? [] : part.split(':').map((group) => parseInt(group, 16)));
  const gap = plain.indexOf('::');
  const before = groups(gap >= 0 ? plain.slice(0, gap) : plain);
  const after = gap >= 0 ? groups(plain.slice(gap + 2)) : [];
  const all = gap >= 0 ? [...before, ...new Array<number>(8 - before.length - after.length).fill(0), ...after] : before;
  if (all.length !== 8 || all.some((group) => !Number.isInteger(group) || group < 0 || group > 0xffff)) return undefined;
  const bytes = new Uint8Array(16);
  all.forEach((group, i) => {
    bytes[i * 2] = group >> 8;
    bytes[i * 2 + 1] = group & 0xff;
  });
  return bytes;
}

/** Four bytes as an address of IPv4. */
const v4 = (bytes: Uint8Array, xor = 0): string => [...bytes].map((byte) => byte ^ xor).join('.');

/** Whether the first bytes of `bytes` are `start`. */
const begins = (bytes: Uint8Array, start: number[]): boolean => start.every((byte, i) => bytes[i] === byte);

/**
 * Whether the internet leads to `address`, an address of IPv4 or IPv6 as text: whether a program may have
 * the host connect to it. An address of IPv6 that holds one of IPv4 (mapped, NAT64, 6to4, Teredo) is held
 * to the rule by the address it holds; Teredo's by both of the ones it holds. Anything that is no address,
 * or has a zone, is not public.
 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !PRIVATE_V4.check(address, 'ipv4');
  const bytes = bytesOfV6(address);
  if (bytes === undefined) return false;
  // ::ffff:0:0/96, an address of IPv4 mapped, and 64:ff9b::/96, the one of NAT64.
  if (begins(bytes, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff]) || begins(bytes, [0, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0])) {
    return isPublicAddress(v4(bytes.subarray(12)));
  }
  // Everything else outside 2000::/3, the addresses of the internet, is not on it.
  if ((bytes[0]! & 0xe0) !== 0x20) return false;
  // 2002::/16, 6to4, holds the address of IPv4 after its first two bytes.
  if (begins(bytes, [0x20, 0x02])) return isPublicAddress(v4(bytes.subarray(2, 6)));
  // 2001::/32, Teredo, holds its server's address, and its client's with every bit flipped.
  if (begins(bytes, [0x20, 0x01, 0, 0])) return isPublicAddress(v4(bytes.subarray(4, 8))) && isPublicAddress(v4(bytes.subarray(12), 0xff));
  return !PRIVATE_V6.check(address, 'ipv6');
}

/** A request that went wrong in a way the program is told of in these words. */
class Failed extends Error {}

/** The body-related headers a request loses when a redirect makes it a GET. */
const BODY_HEADERS = ['content-type', 'content-encoding', 'content-language', 'content-location', 'content-length'];

/** Whether a header's name may be set by a program. */
const mayBeSet = (name: string): boolean =>
  HEADER_NAME.test(name) && !FORBIDDEN_HEADERS.includes(name) && !FORBIDDEN_HEADER_STARTS.some((start) => name.startsWith(start));

/** What `{{NAME}}` looks like, as it is written, and in a URL that encoded its braces. */
const PLACE = /\{\{([A-Z][A-Z0-9_]{0,63})\}\}|%7B%7B([A-Z][A-Z0-9_]{0,63})%7D%7D/gi;

/** Text as the bytes of its UTF-8, each written as the one character of the same number. */
const latin1 = (text: string): string => Buffer.from(text, 'utf8').toString('latin1');

/** A request after the secrets were put in it: the URL, headers and body to send, and whether any was put. */
interface Prepared {
  url: URL;
  headers: [string, string][];
  body: Uint8Array | null;
  put: boolean;
}

/**
 * Puts the host's secrets in the request where it names them, for the host name `host`. It throws for a
 * request that names a secret of another site, before anything is sent.
 */
function putSecrets(request: FetchRequest, host: string, secrets: Secrets): Prepared {
  let put = false;
  const swap = (text: string, as: (value: string) => string): string =>
    text.replace(PLACE, (whole, written: string | undefined, encoded: string | undefined) => {
      const name = written ?? encoded ?? '';
      // A name is in capitals: an encoded brace may be in either case, the name may not.
      if (!/^[A-Z][A-Z0-9_]*$/.test(name)) return whole;
      const secret = secrets.get(name);
      if (secret === undefined) return whole;
      if (secret.site !== host) {
        throw new Failed(`the secret ${name} is for ${secret.site}, and this request is to ${host}: nothing was sent`);
      }
      put = true;
      return as(secret.value);
    });
  // In the URL a value is encoded, so that it comes to the site as it is, whatever it holds.
  const urlText = swap(request.url, encodeURIComponent);
  const headers = request.headers.map(([name, value]): [string, string] => [name, swap(value, (secret) => secret)]);
  // The body is read as bytes, each one character, so that one that is not UTF-8 comes through whole.
  let body = request.body;
  if (body !== null) {
    const text = Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString('latin1');
    const swapped = swap(text, latin1);
    if (swapped !== text) body = new Uint8Array(Buffer.from(swapped, 'latin1'));
  }
  let url: URL;
  try {
    url = new URL(urlText);
  } catch {
    throw new Failed('the URL cannot be read once the secrets are put in it');
  }
  if (url.hostname !== host) throw new Failed('a secret may not be put in the host name');
  return { url, headers, body, put };
}

/**
 * What takes every secret's value out of a text, in each form it may come back in: as it is, and as a URL
 * writes it. `bytes` is for text whose characters are bytes, as Node gives headers and as a body is read.
 */
function scrubberOf(secrets: Secrets): { text: (text: string) => string; bytes: (text: string) => string } {
  const forms: { form: string; name: string }[] = [];
  for (const [name, { value }] of secrets) {
    const written = new Set([value, encodeURIComponent(value), JSON.stringify(value).slice(1, -1)]);
    try {
      const url = new URL(`https://x/${value}?${value}`);
      written.add(url.pathname.slice(1));
      written.add(url.search.slice(1));
    } catch {
      // A value a URL cannot hold comes back in none of its forms.
    }
    for (const form of written) if (form !== '') forms.push({ form, name });
  }
  // The longest first, so that a value that holds another is taken out whole.
  forms.sort((a, b) => b.form.length - a.form.length);
  const asBytes = forms.map(({ form, name }) => ({ form: latin1(form), name }));
  const scrub = (list: typeof forms) => (text: string): string =>
    list.reduce((done, { form, name }) => (done.includes(form) ? done.split(form).join(`{{${name}}}`) : done), text);
  return { text: scrub(forms), bytes: scrub(asBytes) };
}

/** Resolves as `promise` does, or rejects with the signal's reason once it is aborted. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((settle, reject) => {
    const off = (): void => reject(signal.reason);
    signal.addEventListener('abort', off, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', off);
        settle(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', off);
        reject(error);
      },
    );
  });
}

/** The statuses whose `location` is followed. */
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** Makes a fetcher. See the top of this file for what it does. */
export function createFetcher(options: FetcherOptions = {}): Fetcher {
  const secrets: Secrets = options.secrets ?? new Map();
  const resolve = options.resolve ?? ((host: string): Promise<Address[]> => lookupName(host, { all: true, order: 'verbatim' }));
  const allow = options.allow ?? ((address: string): boolean => isPublicAddress(address));
  const timeoutMs = options.timeoutMs ?? FETCH_MS;
  const scrub = scrubberOf(secrets);

  /** The addresses of `host` that may be connected to. It throws if there is none. */
  async function addressesOf(host: string, signal: AbortSignal): Promise<Address[]> {
    const bare = host.startsWith('[') ? host.slice(1, -1) : host;
    const family = isIP(bare);
    let found: Address[];
    if (family !== 0) {
      found = [{ address: bare, family }];
    } else {
      try {
        found = await abortable(resolve(bare), signal);
      } catch (error) {
        if (signal.aborted) throw error;
        throw new Failed(`${host} could not be found`);
      }
    }
    const allowed = found.filter(({ address, family }) => allow(address, family));
    if (found.length === 0) throw new Failed(`${host} could not be found`);
    if (allowed.length === 0) throw new Failed(`${host} is not on the public internet, and only a public address may be asked`);
    return allowed;
  }

  /** Sends one request to one of `addresses`, and resolves with the head of its answer. */
  function send(url: URL, method: string, headers: Record<string, string>, body: Uint8Array | null, addresses: Address[], signal: AbortSignal): Promise<IncomingMessage> {
    return new Promise<IncomingMessage>((settle, reject) => {
      const request = httpsRequest(url, {
        method,
        headers,
        // A connection of its own, with no proxy and nothing kept for the next request.
        agent: false,
        signal,
        // Room for the head of an answer with more headers than may be passed on, which are then left out.
        maxHeaderSize: 65536,
        ...(options.ca === undefined ? {} : { ca: options.ca }),
        // The connection goes to an address that was held to the rule, and to no other the name may have now.
        lookup: (_name, lookupOptions, done) => {
          if ((lookupOptions as { all?: boolean }).all) {
            (done as unknown as (error: null, all: Address[]) => void)(null, addresses);
          } else {
            done(null, addresses[0]!.address, addresses[0]!.family);
          }
        },
      });
      request.once('response', settle);
      request.once('error', reject);
      request.end(body === null ? undefined : Buffer.from(body.buffer, body.byteOffset, body.byteLength));
    });
  }

  /** Reads the body of an answer, inflated, and stops the moment it is more than `MAX_FETCHED_BYTES`. */
  function readBody(answer: IncomingMessage, method: string, signal: AbortSignal): Promise<Buffer> {
    const status = answer.statusCode ?? 0;
    if (method === 'HEAD' || status === 204 || status === 304) {
      answer.resume();
      return Promise.resolve(Buffer.alloc(0));
    }
    const tooMuch = (): Failed => new Failed(`the answer is more than ${MAX_FETCHED_BYTES} bytes, which is the most a program may be given`);
    const declared = Number(answer.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_FETCHED_BYTES) {
      answer.destroy();
      return Promise.reject(tooMuch());
    }
    const encoding = (answer.headers['content-encoding'] ?? '').trim().toLowerCase();
    // What arrives cut short is taken as far as it came, as a browser does.
    const flush = { flush: zlib.Z_SYNC_FLUSH, finishFlush: zlib.Z_SYNC_FLUSH };
    const inflater: Transform | undefined =
      encoding === 'gzip' || encoding === 'x-gzip' ? createGunzip(flush)
      : encoding === 'deflate' ? createInflate(flush)
      : encoding === 'br' ? createBrotliDecompress({ flush: zlib.BROTLI_OPERATION_FLUSH, finishFlush: zlib.BROTLI_OPERATION_FLUSH })
      : undefined;
    return new Promise<Buffer>((settle, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let raw = 0;
      let over = false;
      const end = (error?: unknown): void => {
        if (over) return;
        over = true;
        signal.removeEventListener('abort', aborted);
        if (error === undefined) {
          settle(Buffer.concat(chunks, size));
          return;
        }
        answer.destroy();
        inflater?.destroy();
        reject(error);
      };
      const aborted = (): void => end(signal.reason);
      signal.addEventListener('abort', aborted, { once: true });
      const take = (chunk: Buffer): void => {
        if (over) return;
        size += chunk.length;
        if (size > MAX_FETCHED_BYTES) end(tooMuch());
        else chunks.push(chunk);
      };
      answer.on('data', (chunk: Buffer) => {
        if (over) return;
        raw += chunk.length;
        if (raw > MAX_FETCHED_BYTES) return end(tooMuch());
        if (inflater === undefined) return take(chunk);
        // The answer waits while the inflater is behind, so that it is never handed more than it can take.
        if (!inflater.write(chunk)) {
          answer.pause();
          inflater.once('drain', () => answer.resume());
        }
      });
      answer.once('end', () => (inflater === undefined ? end() : inflater.end()));
      answer.once('error', (error) => end(signal.aborted ? signal.reason : new Failed(`the answer broke off: ${messageOf(error)}`)));
      answer.once('close', () => {
        if (!answer.complete) end(signal.aborted ? signal.reason : new Failed('the connection was closed before the whole answer came'));
      });
      if (inflater !== undefined) {
        inflater.on('data', take);
        inflater.once('end', () => end());
        inflater.once('error', (error) => end(new Failed(`the answer could not be inflated (${encoding}): ${messageOf(error)}`)));
      }
    });
  }

  /**
   * The answer as the program is given it, with no secret in it. Its headers are those the wire lets through,
   * in their order, with their names in lower case: no cookie, as none is kept, no name that is not a token
   * and no value with a line break or a NUL, and only as many as fit in `MAX_FETCH_HEADERS` and
   * `MAX_FETCH_HEADER_BYTES`. The rest are left out.
   */
  function answerOf(answer: IncomingMessage, url: URL, body: Buffer): FetchAnswer {
    const headers: [string, string][] = [];
    const raw = answer.rawHeaders;
    let bytes = 0;
    for (let i = 0; i + 1 < raw.length && headers.length < MAX_FETCH_HEADERS; i += 2) {
      const name = raw[i]!.toLowerCase();
      const value = scrub.bytes(raw[i + 1]!);
      if (name === 'set-cookie' || name === 'set-cookie2' || !HEADER_NAME.test(name) || /[\r\n\0]/.test(value)) continue;
      const size = Buffer.byteLength(name) + Buffer.byteLength(value);
      if (bytes + size > MAX_FETCH_HEADER_BYTES) break;
      bytes += size;
      headers.push([name, value]);
    }
    const href = scrub.text(url.href);
    if (Buffer.byteLength(href) > MAX_FETCHED_URL_BYTES) throw new Failed(`the answer came from a URL longer than ${MAX_FETCHED_URL_BYTES} bytes`);
    const scrubbed = secrets.size === 0 ? body : Buffer.from(scrub.bytes(body.toString('latin1')), 'latin1');
    return {
      status: answer.statusCode ?? 0,
      url: href,
      headers,
      body: new Uint8Array(scrubbed.buffer, scrubbed.byteOffset, scrubbed.byteLength),
    };
  }

  /** The request, with its redirects. It throws what went wrong. */
  async function ask(request: FetchRequest, signal: AbortSignal): Promise<FetchAnswer> {
    let first: URL;
    try {
      first = new URL(request.url);
    } catch {
      throw new Failed('the URL cannot be read');
    }
    if (first.protocol !== 'https:') throw new Failed(`only https may be asked, and this URL is ${first.protocol.slice(0, -1)}`);
    if (first.username !== '' || first.password !== '') throw new Failed('a URL may not name a user or a password');
    if (!FETCH_METHODS.includes(request.method)) throw new Failed(`the method ${request.method} may not be used`);
    if (request.headers.length > MAX_FETCH_HEADERS) throw new Failed(`a request may have at most ${MAX_FETCH_HEADERS} headers`);
    for (const [name] of request.headers) {
      if (!mayBeSet(name)) throw new Failed(`the header ${name} may not be set`);
    }
    if (request.body !== null && (request.method === 'GET' || request.method === 'HEAD')) throw new Failed(`a ${request.method} has no body`);

    let { url, headers: given, body, put } = putSecrets(request, first.hostname, secrets);
    let method = request.method;
    const headers: Record<string, string> = {};
    for (const [name, value] of given) headers[name] = name in headers ? `${headers[name]}, ${value}` : value;

    for (let redirects = 0; ; redirects += 1) {
      const addresses = await addressesOf(url.hostname, signal);
      const sent: Record<string, string> = {
        ...headers,
        'accept-encoding': 'gzip, deflate, br',
        'user-agent': USER_AGENT,
        ...(body === null ? {} : { 'content-length': String(body.byteLength) }),
      };
      const answer = await send(url, method, sent, body, addresses, signal);
      const status = answer.statusCode ?? 0;
      const location = answer.headers.location;
      if (!REDIRECTS.has(status) || location === undefined) return answerOf(answer, url, await readBody(answer, method, signal));

      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        // A redirect that leads nowhere is the answer.
        return answerOf(answer, url, await readBody(answer, method, signal));
      }
      // A secret goes to its site alone: a redirect away from it is the answer, and the program may follow it itself.
      if (put && next.hostname !== url.hostname) return answerOf(answer, url, await readBody(answer, method, signal));
      answer.destroy();
      if (redirects === MAX_REDIRECTS) throw new Failed(`the request was redirected more than ${MAX_REDIRECTS} times`);
      if (next.protocol !== 'https:') throw new Failed(`the request was redirected to a URL that is ${next.protocol.slice(0, -1)}, and only https may be asked`);
      if (next.username !== '' || next.password !== '') throw new Failed('the request was redirected to a URL that names a user or a password');
      // As a browser does: 303 asks again with GET, and so do 301 and 302 after a POST; 307 and 308 keep the method and the body.
      if ((status === 303 && method !== 'HEAD') || ((status === 301 || status === 302) && method === 'POST')) {
        method = 'GET';
        body = null;
        for (const name of BODY_HEADERS) delete headers[name];
      }
      // What a program says of who it is is for the site it asked, not for the one it is sent on to.
      if (next.hostname !== url.hostname) delete headers.authorization;
      url = next;
    }
  }

  return async (request: FetchRequest, signal: AbortSignal): Promise<FetchAnswer> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Failed(`no answer came within ${timeoutMs / 1000} s`)), timeoutMs);
    const calledOff = (): void => controller.abort(new Failed('the request was called off'));
    if (signal.aborted) calledOff();
    else signal.addEventListener('abort', calledOff, { once: true });
    try {
      return await ask(request, controller.signal);
    } catch (thrown) {
      const error = controller.signal.aborted ? controller.signal.reason : thrown;
      let host = '';
      try {
        host = new URL(request.url).host;
      } catch {
        // The URL was said to be unreadable already.
      }
      const sentence = error instanceof Failed ? error.message : `the request to ${host} failed: ${messageOf(error)}`;
      const said = scrub.text(sentence);
      return { error: said.length > MAX_TEXT_CHARS ? `${said.slice(0, MAX_TEXT_CHARS - 3)}...` : said };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', calledOff);
    }
  };
}

// A certificate for this machine's public address, from an authority that speaks ACME (RFC 8555), so that a
// browser takes files from a host that has no domain name. The authority of `mv-host` is Let's Encrypt.
//
// A certificate for an address (RFC 8738) is asked for as one for a name is. The authority proves the
// address is ours by connecting to it on TCP port 443 and looking for a certificate that only we can have
// made (RFC 8737, tls-alpn-01): it holds a digest of the authority's token and our account's key. That is
// the port the files are served on, so a host that was given a certificate is one visitors can reach.
//
// What is here talks to the authority and makes what it asks for. It keeps nothing: ./files.ts holds the
// port, answers the authority's connection with the `Proof`, and keeps the certificate.

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

import { messageOf } from './errors.ts';

/** Where Let's Encrypt says what it offers. */
export const LETS_ENCRYPT = 'https://acme-v02.api.letsencrypt.org/directory';
/** The kind of certificate asked for: the only kind Let's Encrypt gives for an address. It lasts 160 hours. */
const PROFILE = 'shortlived';
/** How long the authority may take over one answer, in milliseconds. */
const ANSWER_MS = 30_000;
/** How long the authority may take to look at the proof, and then to sign, in milliseconds. */
const DECIDES_MS = 120_000;
/** How long to wait between two looks at what the authority decided, in milliseconds, if it does not say. */
const LOOK_EVERY_MS = 2_000;
/** The longest answer that is read, in bytes. */
const MAX_ANSWER_LEN = 256 * 1024;

/** The protocol the authority asks for when it connects to look at the proof. */
export const PROOF_PROTOCOL = 'acme-tls/1';

/** What the authority is shown when it connects with `PROOF_PROTOCOL`: a certificate and its key, as PEM. */
export interface Proof {
  cert: string;
  key: string;
}

/** A certificate that was given: the chain and the key, as PEM. */
export interface Certificate {
  chain: string;
  key: string;
}

/** What went wrong, in the authority's words if it has any. `kind` is the last part of its name for it (`rateLimited`, `connection`). */
export class AcmeError extends Error {
  readonly kind: string;
  /** When the authority says to come back, in milliseconds from now, if it does. */
  readonly retryMs: number | undefined;

  constructor(message: string, kind = '', retryMs?: number) {
    super(message);
    this.name = 'AcmeError';
    this.kind = kind;
    this.retryMs = retryMs;
  }
}

// --- DER, the few parts of it a request and a proof are made of ---

/** One value of DER: its tag, its length and what is in it. */
function der(tag: number, ...parts: Uint8Array[]): Buffer {
  const body = Buffer.concat(parts);
  const length: number[] = [];
  for (let left = body.length; left > 0; left >>>= 8) length.unshift(left & 0xff);
  const head = body.length < 0x80 ? [tag, body.length] : [tag, 0x80 | length.length, ...length];
  return Buffer.concat([Buffer.from(head), body]);
}

const sequence = (...parts: Uint8Array[]): Buffer => der(0x30, ...parts);
const octets = (...parts: Uint8Array[]): Buffer => der(0x04, ...parts);
const bits = (bytes: Uint8Array): Buffer => der(0x03, Buffer.from([0]), bytes);
const TRUE = der(0x01, Buffer.from([0xff]));

/** An object identifier, written with dots. */
function oid(text: string): Buffer {
  const [first = 0, second = 0, ...rest] = text.split('.').map(Number);
  const bytes = [first * 40 + second];
  for (const arc of rest) {
    const digits = [arc & 0x7f];
    for (let left = Math.floor(arc / 128); left > 0; left = Math.floor(left / 128)) digits.unshift((left & 0x7f) | 0x80);
    bytes.push(...digits);
  }
  return der(0x06, Buffer.from(bytes));
}

const ECDSA_SHA256 = sequence(oid('1.2.840.10045.4.3.2'));

/** An address of IPv4 as the one name a certificate is for. */
const forAddress = (address: string): Buffer =>
  sequence(oid('2.5.29.17'), octets(sequence(der(0x87, Buffer.from(address.split('.').map(Number))))));

/** `body` with the signature of `key` under it, as certificates and requests for them both are. */
const signed = (body: Buffer, key: KeyObject): Buffer => sequence(body, ECDSA_SHA256, bits(sign('sha256', body, key)));

const publicPart = (key: KeyObject): Buffer => (key.type === 'public' ? key : createPublicKey(key)).export({ type: 'spki', format: 'der' });

/** The request for a certificate for `address`, whose key is `key`. */
export function requestFor(address: string, key: KeyObject): Buffer {
  const extensions = sequence(oid('1.2.840.113549.1.9.14'), der(0x31, sequence(forAddress(address))));
  return signed(sequence(der(0x02, Buffer.from([0])), sequence(), publicPart(key), der(0xa0, extensions)), key);
}

const newKey = (): KeyObject => generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
const keyPem = (key: KeyObject): string => key.export({ type: 'pkcs8', format: 'pem' }) as string;

/** A certificate for `address` and the key `held`, signed with `by`, from and until two times in Unix milliseconds, as PEM. */
export function certificateFor(address: string, held: KeyObject, by: KeyObject, from: number, until: number, ...extensions: Uint8Array[]): string {
  const time = (at: number): Buffer => der(0x17, Buffer.from(`${new Date(at).toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));
  const name = sequence(der(0x31, sequence(oid('2.5.4.3'), der(0x0c, Buffer.from('mv-host')))));
  // A positive number, and one that does not begin with a zero byte.
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x40;
  const body = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    ECDSA_SHA256,
    name,
    sequence(time(from), time(until)),
    name,
    publicPart(held),
    der(0xa3, sequence(forAddress(address), ...extensions)),
  );
  return `-----BEGIN CERTIFICATE-----\n${signed(body, by).toString('base64').replace(/.{1,64}/g, '$&\n')}-----END CERTIFICATE-----\n`;
}

/** The proof for `address`: a certificate that signed itself, for that address alone, with the digest of `authorization` in it. */
export function proofFor(address: string, authorization: string): Proof {
  const key = newKey();
  const day = 24 * 60 * 60 * 1000;
  const digest = createHash('sha256').update(authorization).digest();
  const mark = sequence(oid('1.3.6.1.5.5.7.1.31'), TRUE, octets(octets(digest)));
  return { cert: certificateFor(address, key, key, Date.now() - day, Date.now() + 7 * day, mark), key: keyPem(key) };
}

/** The name the authority asks for when it connects to look at the proof for `address` (RFC 8738). */
export const proofName = (address: string): string => `${address.split('.').reverse().join('.')}.in-addr.arpa`;

// --- the authority ---

const base64url = (data: string | Uint8Array): string => Buffer.from(data as Uint8Array).toString('base64url');

/** The members of an account's public key, in the order its digest is made over. */
function jwkOf(account: KeyObject): Record<string, string | undefined> {
  const { crv, kty, x, y } = createPublicKey(account).export({ format: 'jwk' });
  return { crv, kty, x, y };
}

/** A new key for an account with an authority, as PEM. The key is the account: whoever has it can ask in its name. */
export const newAccount = (): string => keyPem(newKey());

/** One answer of the authority: where it is, what it says, and how long to wait before asking again. */
interface Answer {
  url: string;
  text: string;
  json: Record<string, any>;
  retryMs: number | undefined;
}

/** How long a `Retry-After` says to wait, in milliseconds. */
function retryAfter(header: string | null): number | undefined {
  if (header === null) return undefined;
  const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

/** The body of an answer as text. One that is longer than an authority has reason to send is not read to its end. */
async function textOf(response: Response): Promise<string> {
  const parts: Uint8Array[] = [];
  let length = 0;
  for await (const part of response.body ?? []) {
    length += part.length;
    if (length > MAX_ANSWER_LEN) throw new AcmeError('the authority sent too long an answer');
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}

/** The connection to an authority, signed for by one account. */
class Authority {
  #account: KeyObject;
  #signal: AbortSignal;
  /** The number the authority wants in the next request, which it gives with every answer. */
  #nonce: string | undefined;
  #newNonce = '';
  /** The account's address at the authority, once it has one. */
  #kid: string | undefined;

  constructor(account: KeyObject, signal: AbortSignal) {
    this.#account = account;
    this.#signal = signal;
  }

  async #fetch(url: string, init: RequestInit = {}): Promise<{ response: Response; text: string }> {
    try {
      const response = await fetch(url, {
        ...init,
        redirect: 'error',
        headers: { 'user-agent': 'mv-host', ...init.headers },
        signal: AbortSignal.any([this.#signal, AbortSignal.timeout(ANSWER_MS)]),
      });
      this.#nonce = response.headers.get('replay-nonce') ?? undefined;
      return { response, text: await textOf(response) };
    } catch (error) {
      if (error instanceof AcmeError) throw error;
      // `fetch` says only that it failed, and why in its cause.
      const cause = error instanceof Error && error.cause !== undefined ? error.cause : error;
      throw new AcmeError(`${new URL(url).host} cannot be asked: ${messageOf(cause)}`, 'unreachable');
    }
  }

  /** Reads what the authority offers, and signs in with the account, which makes it if the authority does not know it. */
  async open(directory: string): Promise<{ newOrder: string }> {
    const { response, text } = await this.#fetch(directory);
    if (!response.ok) throw new AcmeError(`${new URL(directory).host} answered ${response.status}`, 'unreachable');
    const offers = JSON.parse(text) as Record<string, string>;
    this.#newNonce = offers.newNonce!;
    const { url } = await this.post(offers.newAccount!, { termsOfServiceAgreed: true });
    this.#kid = url;
    return { newOrder: offers.newOrder! };
  }

  /** Sends one signed request, and reads the answer. Without `payload` it only asks for what is at `url`. */
  async post(url: string, payload?: unknown): Promise<Answer> {
    for (let again = 0; ; again += 1) {
      if (this.#nonce === undefined) await this.#fetch(this.#newNonce, { method: 'HEAD' });
      const head = base64url(JSON.stringify({ alg: 'ES256', nonce: this.#nonce, url, ...(this.#kid === undefined ? { jwk: jwkOf(this.#account) } : { kid: this.#kid }) }));
      const body = payload === undefined ? '' : base64url(JSON.stringify(payload));
      const signature = base64url(sign('sha256', Buffer.from(`${head}.${body}`), { key: this.#account, dsaEncoding: 'ieee-p1363' }));
      const { response, text } = await this.#fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/jose+json' },
        body: JSON.stringify({ protected: head, payload: body, signature }),
      });
      let json: Record<string, any> = {};
      try {
        json = JSON.parse(text) as Record<string, any>;
      } catch {
        // A certificate is no JSON.
      }
      const retryMs = retryAfter(response.headers.get('retry-after'));
      if (response.ok) return { url: response.headers.get('location') ?? url, text, json, retryMs };
      const kind = String(json.type ?? '').split(':').pop()!;
      // A number that has gone stale is no fault: the answer brought a new one.
      if (kind === 'badNonce' && again < 4) continue;
      throw new AcmeError(String(json.detail ?? `${new URL(url).host} answered ${response.status}`), kind, retryMs);
    }
  }

  /** Asks for what is at `url` until `decided` says it is, and gives it. */
  async until(url: string, decided: (status: string) => boolean): Promise<Answer> {
    const end = Date.now() + DECIDES_MS;
    for (;;) {
      const answer = await this.post(url);
      if (decided(String(answer.json.status))) return answer;
      const wait = Math.max(250, Math.min(answer.retryMs ?? LOOK_EVERY_MS, 30_000));
      if (Date.now() + wait > end) throw new AcmeError('the authority took too long to decide');
      await new Promise<void>((settle, stop) => {
        const stopped = (): void => (clearTimeout(timer), stop(new AcmeError('the host stopped')));
        const timer = setTimeout(() => (this.#signal.removeEventListener('abort', stopped), settle()), wait);
        if (this.#signal.aborted) stopped();
        else this.#signal.addEventListener('abort', stopped, { once: true });
      });
    }
  }

  /** The digest of the account's key, which a proof holds beside the authority's token. */
  thumbprint(): string {
    return createHash('sha256').update(JSON.stringify(jwkOf(this.#account))).digest('base64url');
  }
}

/** What a certificate is asked for with. */
export interface Asked {
  /** The authority: the address of its directory. */
  directory: string;
  /** The account's key, as PEM (`newAccount`). */
  account: string;
  /** The address the certificate is for, of IPv4. */
  address: string;
  /** Has port 443 of the address show `proof` to whoever connects with `PROOF_PROTOCOL`, or nothing any more. */
  show(proof: Proof | undefined): void;
  /** Ends the asking. */
  signal: AbortSignal;
}

/**
 * Asks for a certificate, and gives it with its new key. It throws an `AcmeError` if the authority cannot be
 * asked or does not give one. Asking accepts the authority's terms.
 */
export async function askCertificate({ directory, account, address, show, signal }: Asked): Promise<Certificate> {
  const authority = new Authority(createPrivateKey(account), signal);
  const { newOrder } = await authority.open(directory);
  const order = await authority.post(newOrder, { identifiers: [{ type: 'ip', value: address }], profile: PROFILE });
  try {
    for (const url of order.json.authorizations as string[]) {
      const { json } = await authority.post(url);
      // The authority remembers for a while that the address was proven.
      if (json.status === 'valid') continue;
      const challenge = (json.challenges as Record<string, any>[]).find(({ type }) => type === 'tls-alpn-01');
      if (challenge === undefined) throw new AcmeError('the authority offers no way to prove the address over TLS');
      show(proofFor(address, `${challenge.token}.${authority.thumbprint()}`));
      await authority.post(challenge.url, {});
      const decided = (await authority.until(url, (status) => status !== 'pending' && status !== 'processing')).json;
      if (decided.status === 'valid') continue;
      const error = (decided.challenges as Record<string, any>[]).find((each) => each.error !== undefined)?.error;
      throw new AcmeError(String(error?.detail ?? 'the proof was not accepted'), String(error?.type ?? 'unauthorized').split(':').pop());
    }
  } finally {
    show(undefined);
  }
  const key = newKey();
  await authority.post(order.json.finalize, { csr: base64url(requestFor(address, key)) });
  const done = (await authority.until(order.url, (status) => status === 'valid' || status === 'invalid')).json;
  if (done.status !== 'valid') throw new AcmeError(String(done.error?.detail ?? 'the authority did not sign the certificate'));
  return { chain: (await authority.post(done.certificate)).text, key: keyPem(key) };
}

// What a person's account is made of: a Nostr key, the events it signs (NIP-01) and the few kinds of record this
// world writes with it. The page, the relay (apps/relay) and the tests read this one text.
//
// Every record the world writes is an addressable event of kind 30078 (NIP-78, application data) whose `d` begins
// with `ws.lobby.`, so that nothing else a person keeps under the same key is ever touched:
//
//   * `ws.lobby.device:<identity>` says that the world identity in hex is this account's: it is what a person shows the
//     people they meet (`PeerReliable::About` in shared/proto), and it lets those who follow them find that identity at
//     a node. Its content is `{"name": ...}`. It ends with its `expiration` (NIP-40), and is renewed before it does.
//   * `ws.lobby.follow:<pubkey>` says whether the account follows that one: a `state` of `on` or `off`. One record for
//     each person, so that two devices that follow two people at once do not undo each other.
//
// A name is what a person calls themselves, cleaned of what could pass for another's: it is always shown with the first
// four hex digits of the key after it, and the star of somebody followed is checked by the whole key, never the name.

import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { bech32 } from '@scure/base';

/** The kind of every record this world writes. */
export const APP_KIND = 30078;
/** A person's profile, which is read for the name of somebody who has written no record here yet, and never written. */
export const PROFILE_KIND = 0;
/** What every record's `d` begins with, and what each kind is called in its `t`. */
export const PREFIX = 'ws.lobby.';
export const DEVICE = 'ws.lobby.device';
export const FOLLOW = 'ws.lobby.follow';
/** How long a record of a device lasts, and how little of that may be left before it is renewed, in seconds. */
export const DEVICE_SECONDS = 30 * 24 * 3600;
export const RENEW_SECONDS = 20 * 24 * 3600;
/** The longest name, in characters. */
export const NAME_LENGTH = 24;
/** The largest event that is looked at, in bytes of its JSON. A record of this world is far smaller. */
export const EVENT_BYTES = 16 * 1024;

export interface NostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

/** An event before it is signed. */
export type Draft = Pick<NostrEvent, 'created_at' | 'kind' | 'tags' | 'content'>;

const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;

export const toHex = (bytes: Uint8Array): string => bytesToHex(bytes);
export const fromHex = (hex: string): Uint8Array => hexToBytes(hex);

/** The id of an event: the hash of its parts in the order NIP-01 says. */
export function eventId(pubkey: string, draft: Draft): string {
  const text = JSON.stringify([0, pubkey, draft.created_at, draft.kind, draft.tags, draft.content]);
  return toHex(sha256(new TextEncoder().encode(text)));
}

/** The public key of a secret one, in hex. */
export function publicKey(secret: Uint8Array): string {
  return toHex(schnorr.getPublicKey(secret));
}

/** A new secret key. */
export function newSecret(): Uint8Array {
  return schnorr.utils.randomSecretKey();
}

/** Whether these 32 bytes are a secret key: neither 0 nor past the order of the curve. */
export function isSecret(bytes: Uint8Array): boolean {
  try {
    schnorr.getPublicKey(bytes);
    return true;
  } catch {
    return false;
  }
}

export function sign(secret: Uint8Array, draft: Draft): NostrEvent {
  const pubkey = publicKey(secret);
  const id = eventId(pubkey, draft);
  return { ...draft, pubkey, id, sig: toHex(schnorr.sign(fromHex(id), secret)) };
}

/** Whether a thing that came from anywhere is an event whose id and signature are right. */
export function verified(event: unknown): event is NostrEvent {
  if (!event || typeof event !== 'object') return false;
  const { id, pubkey, created_at, kind, tags, content, sig } = event as Record<string, unknown>;
  if (typeof id !== 'string' || !HEX64.test(id) || typeof pubkey !== 'string' || !HEX64.test(pubkey)) return false;
  if (typeof sig !== 'string' || !HEX128.test(sig) || typeof content !== 'string') return false;
  if (!Number.isSafeInteger(created_at) || (created_at as number) < 0 || !Number.isSafeInteger(kind)) return false;
  if (!Array.isArray(tags) || !tags.every((tag) => Array.isArray(tag) && tag.every((part) => typeof part === 'string'))) return false;
  const draft = { created_at: created_at as number, kind: kind as number, tags: tags as string[][], content };
  if (eventId(pubkey, draft) !== id) return false;
  try {
    return schnorr.verify(fromHex(sig), fromHex(id), fromHex(pubkey));
  } catch {
    return false;
  }
}

/** The first value of the first tag of this name. */
export function tag(event: Pick<NostrEvent, 'tags'>, name: string): string | undefined {
  return event.tags.find((one) => one[0] === name)?.[1];
}

/** Where an addressable event lives: a newer one there replaces it. */
export function address(event: Pick<NostrEvent, 'kind' | 'pubkey' | 'tags'>): string {
  return `${event.kind}:${event.pubkey}:${tag(event, 'd') ?? ''}`;
}

/** Whether `a` replaces `b` at the same address: the newer, and of two of one second the lower id (NIP-01). */
export function newer(a: NostrEvent, b: NostrEvent): boolean {
  return a.created_at !== b.created_at ? a.created_at > b.created_at : a.id < b.id;
}

/** Whether an event has ended (NIP-40). */
export function expired(event: Pick<NostrEvent, 'tags'>, now = Date.now() / 1000): boolean {
  const at = Number(tag(event, 'expiration'));
  return Number.isFinite(at) && at <= now;
}

// ---- keys as people write them ----

export const npub = (pubkey: string): string => bech32.encodeFromBytes('npub', fromHex(pubkey));
export const nsec = (secret: Uint8Array): string => bech32.encodeFromBytes('nsec', secret);

/** A secret key as somebody pastes it: `nsec1...` or 64 hex digits. Undefined if it is neither. */
export function readSecret(text: string): Uint8Array | undefined {
  const trimmed = text.trim();
  let bytes: Uint8Array | undefined;
  if (HEX64.test(trimmed.toLowerCase())) bytes = fromHex(trimmed.toLowerCase());
  else if (trimmed.startsWith('nsec1')) {
    try {
      const { prefix, bytes: decoded } = bech32.decodeToBytes(trimmed);
      if (prefix === 'nsec' && decoded.length === 32) bytes = decoded;
    } catch {
      bytes = undefined;
    }
  }
  return bytes && isSecret(bytes) ? bytes : undefined;
}

/** A public key as somebody pastes it: `npub1...` or 64 hex digits, in hex. */
export function readPublic(text: string): string | undefined {
  const trimmed = text.trim().toLowerCase();
  if (HEX64.test(trimmed)) return trimmed;
  try {
    const { prefix, bytes } = bech32.decodeToBytes(trimmed);
    return prefix === 'npub' && bytes.length === 32 ? toHex(bytes) : undefined;
  } catch {
    return undefined;
  }
}

// ---- names ----

/** What may not be in a name: controls, marks that turn text round or hide it, `#`, which comes before the key, and the star. */
const UNNAMED = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}#★☆⭐]/gu;

/** A name as it is shown: of letters people read, with no space at either end or two together, and not too long. */
export function cleanName(name: unknown): string {
  if (typeof name !== 'string') return '';
  const cleaned = name.normalize('NFKC').replace(UNNAMED, '').replace(/\s+/gu, ' ').trim();
  return [...cleaned].slice(0, NAME_LENGTH).join('').trim();
}

/** The four hex digits that follow every name, from the key. */
export const shortKey = (pubkey: string): string => pubkey.slice(0, 4);

/** How a person is written: their name and the start of their key, or the key's start alone while they have no name. */
export function label(pubkey: string, name: string): string {
  return `${name || 'Someone'} #${shortKey(pubkey)}`;
}

// ---- the records ----

/** The draft of the record that says this identity is the account's, under this name. */
export function deviceDraft(identity: string, name: string, now = Math.floor(Date.now() / 1000)): Draft {
  return {
    kind: APP_KIND,
    created_at: now,
    tags: [['d', `${DEVICE}:${identity}`], ['t', DEVICE], ['expiration', String(now + DEVICE_SECONDS)]],
    content: JSON.stringify({ name: cleanName(name) }),
  };
}

/** The draft of the record that says whether the account follows `pubkey`. */
export function followDraft(pubkey: string, on: boolean, now = Math.floor(Date.now() / 1000)): Draft {
  return {
    kind: APP_KIND,
    created_at: now,
    tags: [['d', `${FOLLOW}:${pubkey}`], ['t', FOLLOW], ['p', pubkey], ['state', on ? 'on' : 'off']],
    content: '',
  };
}

/** What a record of a device says, if it is one that is good now: whose identity it names and what they are called. */
export function readDevice(event: NostrEvent, now = Date.now() / 1000): { identity: string; name: string } | undefined {
  const d = tag(event, 'd') ?? '';
  const identity = d.slice(DEVICE.length + 1);
  if (event.kind !== APP_KIND || !d.startsWith(`${DEVICE}:`) || !HEX64.test(identity) || expired(event, now)) return undefined;
  try {
    return { identity, name: cleanName((JSON.parse(event.content) as { name?: unknown } | null)?.name) };
  } catch {
    return { identity, name: '' };
  }
}

/** What a record of a follow says: whom, and whether the account follows them. */
export function readFollow(event: NostrEvent): { pubkey: string; on: boolean } | undefined {
  const d = tag(event, 'd') ?? '';
  const pubkey = d.slice(FOLLOW.length + 1);
  if (event.kind !== APP_KIND || !d.startsWith(`${FOLLOW}:`) || !HEX64.test(pubkey) || tag(event, 'p') !== pubkey) return undefined;
  return { pubkey, on: tag(event, 'state') === 'on' };
}

/** The name in a profile (kind 0), for somebody who has none here. */
export function readProfileName(event: NostrEvent): string {
  if (event.kind !== PROFILE_KIND) return '';
  try {
    const profile = JSON.parse(event.content) as { name?: unknown; display_name?: unknown } | null;
    return cleanName(profile?.display_name) || cleanName(profile?.name);
  } catch {
    return '';
  }
}

/**
 * What a person shows those they meet, checked: a record of a device, signed, not ended, and naming the identity the
 * link proved, which is `identity`. Somebody who passes on another's record names another identity than theirs.
 */
export function readStatement(bytes: Uint8Array, identity: string): { event: NostrEvent; name: string } | undefined {
  if (bytes.length === 0 || bytes.length > EVENT_BYTES) return undefined;
  let event: unknown;
  try {
    event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
  if (!verified(event)) return undefined;
  const device = readDevice(event);
  return device?.identity === identity ? { event, name: device.name } : undefined;
}

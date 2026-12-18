// An account whose key comes from a passkey: the PRF extension of WebAuthn gives the same 32 secret bytes for the same
// passkey and the same salt, every time and on every device the passkey is synced to, and the account's secret key is
// derived from them. Nothing of the key is kept anywhere else, so nothing on a server can lose it or give it away, and
// whoever loses the passkey loses the account unless they saved the secret key itself (the tablet shows it).
//
// A browser or a password manager without PRF gives no bytes: then this says so and the person makes a key of their
// own instead (`newSecret` in ./nostr).

import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { isSecret } from './nostr';

/** What the passkey is asked to mix with its own secret. Changing it changes every account made with passkeys. */
const SALT = new TextEncoder().encode('ws.lobby/nostr-key/v1');
/** What the derived key is for, so that the same bytes never become anything else's key. */
const INFO = new TextEncoder().encode('nostr secp256k1 secret key');

export type PasskeyFailure =
  /** This browser has no passkeys at all. */
  | 'unsupported'
  /** The passkey was made or found, but gives no secret bytes: the browser or the password manager has no PRF. */
  | 'no-prf'
  /** The person said no, closed the prompt or let it time out. */
  | 'cancelled'
  /** A passkey was made, and asking it for its bytes takes one more press of a button. */
  | 'again';

export class PasskeyError extends Error {
  readonly failure: PasskeyFailure;

  constructor(failure: PasskeyFailure, message: string) {
    super(message);
    this.failure = failure;
  }
}

export function passkeysPossible(): boolean {
  return typeof PublicKeyCredential !== 'undefined' && !!navigator.credentials?.create;
}

/** The secret key the PRF output gives: the first of a few derivations that is one. */
function keyFrom(output: ArrayBuffer): Uint8Array {
  for (let round = 0; round < 16; round++) {
    const secret = hkdf(sha256, new Uint8Array(output), new Uint8Array([round]), INFO, 32);
    if (isSecret(secret)) return secret;
  }
  throw new PasskeyError('no-prf', 'the passkey gave bytes no key could be made of');
}

function prfOf(credential: Credential | null): ArrayBuffer | undefined {
  const results = (credential as PublicKeyCredential | null)?.getClientExtensionResults() as
    { prf?: { enabled?: boolean; results?: { first?: BufferSource } } } | undefined;
  const first = results?.prf?.results?.first;
  if (!first) return undefined;
  return first instanceof ArrayBuffer ? first : (first as ArrayBufferView).buffer.slice(0) as ArrayBuffer;
}

function failed(error: unknown): never {
  if (error instanceof PasskeyError) throw error;
  const name = (error as { name?: string } | null)?.name;
  if (name === 'NotAllowedError' || name === 'AbortError') throw new PasskeyError('cancelled', 'No passkey was used.');
  throw new PasskeyError('unsupported', error instanceof Error ? error.message : String(error));
}

/**
 * Makes a passkey for a new account of this name, and returns its secret key. A browser that tells the bytes only when
 * the passkey is used is asked again at once. Where that needs another press, it fails with `again`: `fromPasskey` then.
 */
export async function createPasskey(name: string): Promise<Uint8Array> {
  if (!passkeysPossible()) throw new PasskeyError('unsupported', 'This browser has no passkeys.');
  let credential: Credential | null;
  try {
    credential = await navigator.credentials.create({
      publicKey: {
        rp: { name: 'Lobby' },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: name || 'Lobby', displayName: name || 'Lobby' },
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        extensions: { prf: { eval: { first: SALT } } } as AuthenticationExtensionsClientInputs,
      },
    });
  } catch (error) {
    failed(error);
  }
  const output = prfOf(credential);
  if (output) return keyFrom(output);
  const results = (credential as PublicKeyCredential).getClientExtensionResults() as { prf?: { enabled?: boolean } };
  if (results.prf?.enabled === false) throw new PasskeyError('no-prf', 'This passkey cannot make a key.');
  try {
    return await fromPasskey((credential as PublicKeyCredential).rawId);
  } catch (error) {
    if (error instanceof PasskeyError && error.failure === 'cancelled') {
      throw new PasskeyError('again', 'The passkey is made. Use it once to sign in.');
    }
    throw error;
  }
}

/** Signs in with a passkey of this site, the one `id` names or any the person picks, and returns its account's secret key. */
export async function fromPasskey(id?: BufferSource): Promise<Uint8Array> {
  if (!passkeysPossible()) throw new PasskeyError('unsupported', 'This browser has no passkeys.');
  let credential: Credential | null;
  try {
    credential = await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        userVerification: 'required',
        allowCredentials: id ? [{ type: 'public-key', id }] : [],
        extensions: { prf: { eval: { first: SALT } } } as AuthenticationExtensionsClientInputs,
      },
    });
  } catch (error) {
    failed(error);
  }
  const output = prfOf(credential);
  if (!output) throw new PasskeyError('no-prf', 'This passkey cannot make a key. Make a key to save yourself instead.');
  return keyFrom(output);
}

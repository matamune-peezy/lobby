// Where this browser keeps the account it is signed in with: the secret key, sealed with a key the browser made and
// will never hand out (a non-extractable AES-GCM key), both in IndexedDB. Somebody who copies the files of the browser's
// profile gets the sealed key and the sealing key together, so this is no lock against them: it keeps the secret out of
// reach of anything that reads storage as text, and out of the browser's own exports. Signing out deletes both.
//
// An account of an extension (NIP-07) keeps no secret here: only that the extension signs, and for which key.

import { asked, done, openDatabase, within } from '../stores/database';

const DATABASE = 'lobby-account';
const TABLE = 'account';
const KEY = 'current';

export type StoredAccount =
  | { way: 'key'; secret: Uint8Array; passkey: boolean }
  | { way: 'extension'; pubkey: string };

interface Row {
  way: 'key' | 'extension';
  pubkey?: string;
  passkey?: boolean;
  seal?: CryptoKey;
  iv?: Uint8Array;
  sealed?: ArrayBuffer;
}

function open(): Promise<IDBDatabase> {
  return openDatabase(DATABASE, (database) => database.createObjectStore(TABLE));
}

async function put(row: Row | undefined): Promise<void> {
  const database = await open();
  try {
    const transaction = database.transaction(TABLE, 'readwrite');
    const table = transaction.objectStore(TABLE);
    if (row) table.put(row, KEY);
    else table.delete(KEY);
    await done(transaction);
  } finally {
    database.close();
  }
}

/** Keeps the account. It fails where the browser keeps nothing: the person is then signed in until the page goes. */
export async function storeAccount(account: StoredAccount): Promise<void> {
  if (account.way === 'extension') return put({ way: 'extension', pubkey: account.pubkey });
  const seal = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, seal, account.secret as Uint8Array<ArrayBuffer>);
  await put({ way: 'key', passkey: account.passkey, seal, iv, sealed });
}

/** The account kept, if there is one that can be read. */
export async function loadAccount(): Promise<StoredAccount | undefined> {
  const read = async (): Promise<StoredAccount | undefined> => {
    const database = await open();
    let row: Row | undefined;
    try {
      row = (await asked(database.transaction(TABLE).objectStore(TABLE).get(KEY))) as Row | undefined;
    } finally {
      database.close();
    }
    if (row?.way === 'extension' && typeof row.pubkey === 'string') return { way: 'extension', pubkey: row.pubkey };
    if (row?.way !== 'key' || !row.seal || !row.iv || !row.sealed) return undefined;
    const secret = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: row.iv as Uint8Array<ArrayBuffer> }, row.seal, row.sealed);
    return { way: 'key', secret: new Uint8Array(secret), passkey: !!row.passkey };
  };
  return within(read(), undefined);
}

export async function forgetAccount(): Promise<void> {
  await within(put(undefined), undefined);
}

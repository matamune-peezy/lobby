// What a tab keeps for good of its block's program: the host half's `store`, in the page's own IndexedDB. It is
// to a host in a tab what the store's file (apps/host/src/store.ts) is to one in Node: `BlockStore` of
// ../../systems/HostPrograms.
//
// One database holds the store of every block this browser hosted, each entry under its block's name and its key.
// The name comes from the person's root seed and never shows it (`tabStoreName`), so one person's block keeps one
// store when it changes folders, separate from every other block. Everything is read into memory before the store is handed over: a read answers
// from there, and is never behind a write. A write goes to the database in one transaction with every other change
// made since the last, `FLUSH_MS` after the first of them, when the page is hidden, and when the store is closed.
//
// A browser that gives no IndexedDB, or refuses it, gets a store that keeps everything in memory for as long as
// the page is open, and the console says so once. Such a store writes nothing, so what an earlier page kept is not
// written over.

import { sha256 } from '@noble/hashes/sha2.js';

import type { BlockStore } from '../../systems/HostPrograms';
import { asked, done, openDatabase, within } from '../stores/database';

const NAME = 'mv.block-store';
const TABLE = 'kept';

/** How long a write waits at most before it goes to the database, in milliseconds. */
const FLUSH_MS = 250;
/** How long a write that failed waits before it is tried again, in milliseconds. */
const RETRY_MS = 5000;

/** What the name of a store is made from, before the root seed, so that the name is of use for nothing else. */
const LABEL = new TextEncoder().encode('mv block store\0');

/** A store that is open. */
export interface TabStore extends BlockStore {
  /** Writes what waits now, and takes no write after it. A second call does nothing. */
  close(): void;
}

/** The name of the store of the person whose root seed is `rootSeed`: 32 hex digits of a hash over it, which tell nothing of it. */
export function tabStoreName(rootSeed: Uint8Array, id = 'own'): string {
  const both = new Uint8Array(LABEL.length + rootSeed.length);
  both.set(LABEL);
  both.set(rootSeed, LABEL.length);
  const owner = Array.from(sha256(both).subarray(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return id === 'own' ? owner : owner + '/' + id;
}

let database: Promise<IDBDatabase> | undefined;
const opened = (): Promise<IDBDatabase> => (database ??= openDatabase(NAME, (made) => void made.createObjectStore(TABLE)));

const keysOf = (name: string): IDBKeyRange => IDBKeyRange.bound([name, ''], [name, []]);

/** Called after the host closes and queues its last writes. */
export async function forgetTabStore(seed: Uint8Array, id: string): Promise<void> {
  const transaction = (await opened()).transaction(TABLE, 'readwrite');
  transaction.objectStore(TABLE).delete(keysOf(tabStoreName(seed, id)));
  await done(transaction);
}

/** Everything the store `name` holds, or undefined if the browser would not say. */
function readAll(name: string): Promise<Map<string, string> | undefined> {
  const read = async (): Promise<Map<string, string>> => {
    const table = (await opened()).transaction(TABLE).objectStore(TABLE);
    // A key is [name, key]; an array sorts after every string, so this is every key of this name.
    const range = keysOf(name);
    const [keys, values] = await Promise.all([asked(table.getAllKeys(range)), asked(table.getAll(range))]);
    const kept = new Map<string, string>();
    keys.forEach((key, at) => {
      const value: unknown = values[at];
      if (Array.isArray(key) && typeof key[1] === 'string' && typeof value === 'string') kept.set(key[1], value);
    });
    return kept;
  };
  return within(read(), undefined);
}

/**
 * Opens the store of the block named `name` (`tabStoreName`), with everything it holds. It never rejects: where the
 * browser keeps nothing, the store keeps what is written for as long as the page is open.
 */
export async function openTabStore(name: string): Promise<TabStore> {
  const found = typeof indexedDB === 'undefined' ? undefined : await readAll(name);
  const kept = found ?? new Map<string, string>();
  const lasting = found !== undefined;
  if (!lasting) console.warn("This browser keeps nothing of your block's program for it: what it keeps is gone when the page is closed.");

  // The last change of each key that is not in the database yet, null for one taken away.
  const waiting = new Map<string, string | null>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let failing = false;

  const later = (ms: number): void => {
    if (timer === undefined) timer = setTimeout(flush, ms);
  };
  const flush = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (!lasting || waiting.size === 0) return;
    const changes = [...waiting];
    waiting.clear();
    const write = async (): Promise<void> => {
      const transaction = (await opened()).transaction(TABLE, 'readwrite');
      const table = transaction.objectStore(TABLE);
      for (const [key, json] of changes) {
        if (json === null) table.delete([name, key]);
        else table.put(json, [name, key]);
      }
      await done(transaction);
    };
    write().then(
      () => void (failing = false),
      (error: unknown) => {
        // What was not written is written again as it stands now, unless a later change of it waits already.
        for (const [key] of changes) if (!waiting.has(key)) waiting.set(key, kept.get(key) ?? null);
        if (!failing) console.warn("This browser would not keep what your block's program keeps, and is asked again:", error);
        failing = true;
        if (!closed) later(RETRY_MS);
      },
    );
  };
  // A page that is hidden may be closed next without a word: what waits is written while it can be.
  const hidden = (): void => {
    if (document.visibilityState === 'hidden') flush();
  };
  if (lasting && typeof document !== 'undefined') document.addEventListener('visibilitychange', hidden);

  return {
    read: (): [string, string][] => [...kept],
    write(key: string, json: string | null): void {
      if (closed) return;
      if (json === null) kept.delete(key);
      else kept.set(key, json);
      if (!lasting) return;
      waiting.set(key, json);
      later(FLUSH_MS);
    },
    close(): void {
      if (closed) return;
      closed = true;
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', hidden);
      flush();
    },
  };
}

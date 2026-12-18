// What this browser keeps of the person's own block, so that it is there again when the page is: its files, the
// folder they come from, and where it stands. One block, since a person has one.

import { asked, done, openDatabase, within } from './database';
import type { Box } from '../block/BlockPlace';

const NAME = 'mv.own-block';
const TABLE = 'block';
const KEY = 'own';

/** What is kept. */
export interface KeptBlock {
  /** The files last served, block.json among them. */
  files: [path: string, bytes: Uint8Array][];
  /** Where it stands, or stood last. Left out for one that has files and was never put up. */
  box?: Box;
  /** The folder they come from, if the person opened one. A browser lets a page keep the handle, and asks the person again before it may read. */
  folder?: FileSystemDirectoryHandle;
  /** What that folder is called, or a folder that was read once. */
  label?: string;
  /** Whether the person wants it up: a page that starts puts it up then. */
  up: boolean;
}

let database: Promise<IDBDatabase> | undefined;
const opened = (): Promise<IDBDatabase> => (database ??= openDatabase(NAME, (made) => void made.createObjectStore(TABLE)));

/** The block this browser keeps, or undefined: also where the browser keeps nothing. */
export function readOwnBlock(): Promise<KeptBlock | undefined> {
  const read = async (): Promise<KeptBlock | undefined> => {
    const kept = (await asked((await opened()).transaction(TABLE).objectStore(TABLE).get(KEY))) as KeptBlock | undefined;
    return kept && Array.isArray(kept.files) && (!kept.box || kept.box.length === 5) ? kept : undefined;
  };
  return within(read(), undefined);
}

/** Keeps the block in place of what was kept, or forgets it. False if the browser would not. */
export function keepOwnBlock(block: KeptBlock | undefined): Promise<boolean> {
  const write = async (): Promise<boolean> => {
    const transaction = (await opened()).transaction(TABLE, 'readwrite');
    const table = transaction.objectStore(TABLE);
    if (block) table.put(block, KEY);
    else table.delete(KEY);
    await done(transaction);
    return true;
  };
  return within(write(), false);
}

/** The seed of the key this browser hosts with, as a device of the person's of its own: made once and kept. */
export function hostSeed(): Uint8Array {
  const name = 'mv.host-device-seed';
  const kept = localStorage.getItem(name);
  if (kept && /^[0-9a-f]{64}$/.test(kept)) return Uint8Array.from(kept.match(/../g)!, (byte) => parseInt(byte, 16));
  const seed = crypto.getRandomValues(new Uint8Array(32));
  localStorage.setItem(name, Array.from(seed, (byte) => byte.toString(16).padStart(2, '0')).join(''));
  return seed;
}

// What this browser keeps of the person's own block, so that it is there again when the page is: its files, the
// folder they come from, and where it stands. Only the selected block can be up. The list is small even when the files are large.

import { asked, done, openDatabase } from './database';
import type { Box } from '../block/BlockPlace';

const NAME = 'mv.own-block';
const TABLE = 'block';
const INDEX = 'library';

export interface BlockEntry {
  id: string;
  name: string;
  box?: Box;
  label?: string;
  invalid?: boolean;
}

export interface BlockLibrary {
  selected?: string;
  blocks: BlockEntry[];
}

export function entryOf({ id, name, box, label, invalid }: KeptBlock): BlockEntry {
  return { id, name, box, label, invalid };
}

/** What is kept. */
export interface KeptBlock extends BlockEntry {
  /** The files last served, block.json among them. */
  files: [path: string, bytes: Uint8Array][];
  /** The folder they come from, if the person opened one. A browser lets a page keep the handle, and asks the person again before it may read. */
  folder?: FileSystemDirectoryHandle;
  /** Whether the person wants it up: a page that starts puts it up then. */
  up: boolean;
}

let database: Promise<IDBDatabase> | undefined;
const opened = (): Promise<IDBDatabase> => (database ??= openDatabase(NAME, (made) => void made.createObjectStore(TABLE)));

// The original single record keeps its key and the program store it had before there was a list.
async function library(table: IDBObjectStore): Promise<BlockLibrary> {
  const index = await asked(table.get(INDEX)) as BlockLibrary | undefined;
  if (index) return index;
  const old = await asked(table.get('own')) as KeptBlock | undefined;
  if (!old || !Array.isArray(old.files)) return { blocks: [] };
  const kept = { ...old, id: 'own', name: old.label || 'My block' };
  const made = { selected: kept.id, blocks: [entryOf(kept)] };
  table.put(kept, kept.id);
  table.put(made, INDEX);
  return made;
}

export async function readLibrary(): Promise<{ index: BlockLibrary; kept?: KeptBlock }> {
  const transaction = (await opened()).transaction(TABLE, 'readwrite');
  const table = transaction.objectStore(TABLE);
  const index = await library(table);
  const kept = index.selected ? await asked(table.get(index.selected)) as KeptBlock : undefined;
  await done(transaction);
  return { index, kept };
}

export async function readBlock(id: string): Promise<KeptBlock> {
  const table = (await opened()).transaction(TABLE).objectStore(TABLE);
  const block = await asked(table.get(id)) as KeptBlock | undefined;
  if (block?.id !== id) throw new Error('This block is no longer saved here.');
  return block;
}

/** Selection and files change together. A late save from a tab that lost its turn cannot recreate a forgotten block. */
export async function changeLibrary(previous: string | undefined, block?: KeptBlock): Promise<BlockLibrary> {
  const transaction = (await opened()).transaction(TABLE, 'readwrite');
  const table = transaction.objectStore(TABLE);
  const index = await library(table);
  if (index.selected !== previous) throw new Error('Your blocks changed in another tab. Open My blocks again.');
  if (block) {
    const at = index.blocks.findIndex(({ id }) => id === block.id);
    if (at === -1) index.blocks.push(entryOf(block));
    else index.blocks[at] = entryOf(block);
    index.selected = block.id;
    table.put(block, block.id);
  } else if (previous) {
    table.delete(previous);
    index.blocks = index.blocks.filter(({ id }) => id !== previous);
    delete index.selected;
  }
  table.put(index, INDEX);
  await done(transaction);
  return index;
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

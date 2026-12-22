// What a browser still holds of the blocks its page once hosted: their files, where they stood, and what their programs
// kept. A page hosts no block any more, so nothing is added here. It is read so that whoever has a block in it can take
// it to a host of their own, and an entry goes only when they say so (../../systems/ClientOwnBlock).

import { sha256 } from '@noble/hashes/sha2.js';
import { asked, done, openDatabase } from './database';
import type { Box } from '../block/BlockPlace';

/** The database of the blocks: a record for each by its id, and the list of them all. */
const BLOCKS = 'mv.own-block';
const TABLE = 'block';
const INDEX = 'library';
/** The database of what the programs kept, each value under its block's name and its key. */
const KEPT = 'mv.block-store';
const KEPT_TABLE = 'kept';

export interface BlockEntry {
  id: string;
  name: string;
  /** Where it stood last. Left out for one that never did. */
  box?: Box;
  /** What the folder it was served from is called. */
  label?: string;
}

interface BlockLibrary {
  selected?: string;
  blocks: BlockEntry[];
}

interface KeptBlock extends BlockEntry {
  /** The files last served, block.json among them. */
  files: [path: string, bytes: Uint8Array][];
}

const opened = (): Promise<IDBDatabase> => openDatabase(BLOCKS, (made) => void made.createObjectStore(TABLE));
const openedKept = (): Promise<IDBDatabase> => openDatabase(KEPT, (made) => void made.createObjectStore(KEPT_TABLE));

/** The blocks this browser holds. Before there was a list there was one block, under a key of its own. */
export async function savedBlocks(): Promise<BlockEntry[]> {
  const table = (await opened()).transaction(TABLE).objectStore(TABLE);
  const [index, first] = await Promise.all([asked(table.get(INDEX)), asked(table.get('own'))]) as [BlockLibrary | undefined, KeptBlock | undefined];
  if (index) return index.blocks;
  return first && Array.isArray(first.files) ? [{ id: 'own', name: first.label || 'My block', box: first.box, label: first.label }] : [];
}

/** The files of a block that is saved here. */
export async function savedFiles(id: string): Promise<[path: string, bytes: Uint8Array][]> {
  const table = (await opened()).transaction(TABLE).objectStore(TABLE);
  const block = await asked(table.get(id)) as KeptBlock | undefined;
  if (!block) throw new Error('This block is no longer saved here.');
  return block.files;
}

/** The keys of what a block's program kept. The person's part of the name is made from their root seed, and tells nothing of it. */
function keysOf(rootSeed: Uint8Array, id: string): IDBKeyRange {
  const label = new TextEncoder().encode('mv block store\0');
  const both = new Uint8Array(label.length + rootSeed.length);
  both.set(label);
  both.set(rootSeed, label.length);
  const owner = Array.from(sha256(both).subarray(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const name = id === 'own' ? owner : `${owner}/${id}`;
  // An array sorts after every string, so this is every key of this name.
  return IDBKeyRange.bound([name, ''], [name, []]);
}

/** What a block's program kept, as one JSON text of its keys and values, or undefined if it kept nothing. */
export async function savedData(rootSeed: Uint8Array, id: string): Promise<string | undefined> {
  const table = (await openedKept()).transaction(KEPT_TABLE).objectStore(KEPT_TABLE);
  const range = keysOf(rootSeed, id);
  const [keys, values] = await Promise.all([asked(table.getAllKeys(range)), asked(table.getAll(range))]) as [[string, string][], string[]];
  if (keys.length === 0) return undefined;
  return `{\n${keys.map(([, key], at) => `  ${JSON.stringify(key)}: ${values[at]}`).join(',\n')}\n}\n`;
}

/** Takes a block out of this browser, with what its program kept. */
export async function forgetSaved(rootSeed: Uint8Array, id: string): Promise<void> {
  const blocks = (await opened()).transaction(TABLE, 'readwrite');
  const table = blocks.objectStore(TABLE);
  const index = await asked(table.get(INDEX)) as BlockLibrary | undefined;
  table.delete(id);
  if (index) {
    if (index.selected === id) delete index.selected;
    table.put({ ...index, blocks: index.blocks.filter((block) => block.id !== id) }, INDEX);
  }
  await done(blocks);
  const kept = (await openedKept()).transaction(KEPT_TABLE, 'readwrite');
  kept.objectStore(KEPT_TABLE).delete(keysOf(rootSeed, id));
  await done(kept);
}

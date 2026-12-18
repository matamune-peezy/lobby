// The guides `mv-host run` keeps in the folder it serves, for whoever builds there: AGENTS.md (docs/build.md),
// CLAUDE.md and program.d.ts, made by `guideFiles` of `packages/engine/extras/host/HostFolder.ts` from this checkout's
// own files, as a page makes them for a folder it hosts. They are written at each start, and again when the world's
// pages go by another version of the contract. No block may name them (`HostFolder.ts` refuses one that does), so
// writing them is no change of the block, and no visitor is served them.

import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { guideFiles } from '../../../packages/engine/extras/host/HostFolder.ts';
import { initSync, release } from '../../../packages/engine/wasm/mv_client_web.js';

import { codeOf } from './errors.ts';
import { clientModule } from './format.ts';

/** The guide to building a block and the contract, in this checkout. */
const GUIDE = new URL('../../../docs/build.md', import.meta.url);
const CONTRACT = new URL('../../../packages/engine/program.d.ts', import.meta.url);

/** The guides as this checkout makes them now. Its files are read each time, so a pull is seen. */
export async function guides(): Promise<Map<string, Uint8Array>> {
  const [guide, contract, module] = await Promise.all([readFile(GUIDE, 'utf8'), readFile(CONTRACT, 'utf8'), clientModule()]);
  // The module that says the release is the one the host world starts too: started once, it is not started again.
  initSync({ module });
  return guideFiles(guide, contract, release());
}

/**
 * Writes into `folder` each guide whose file there is not what it is to be, in place of whatever lies there, and gives
 * the names it wrote. Nothing else of the folder is touched. It rejects with the first that cannot be written.
 */
export async function writeGuides(folder: string, made: Map<string, Uint8Array> | Promise<Map<string, Uint8Array>> = guides()): Promise<string[]> {
  const written: string[] = [];
  for (const [name, bytes] of await made) {
    const path = join(folder, name);
    if (await holds(path, bytes)) continue;
    // A new file takes the place of the old one: a link that lay there is replaced, and what it leads to is left alone.
    const fresh = join(folder, `.${name}.${process.pid}.new`);
    try {
      await writeFile(fresh, bytes);
      await rename(fresh, path);
    } catch (error) {
      await rm(fresh, { force: true });
      throw error;
    }
    written.push(name);
  }
  return written;
}

/** Whether a plain file at `path` holds these bytes and nothing else. */
async function holds(path: string, bytes: Uint8Array): Promise<boolean> {
  try {
    const found = await lstat(path);
    if (!found.isFile() || found.size !== bytes.length) return false;
    return (await readFile(path)).equals(bytes);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return false;
    throw error;
  }
}

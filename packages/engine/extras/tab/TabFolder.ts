// The folder a tab hosts (./TabHost): files this browser keeps, or a folder of the person's computer that they
// opened for the page. Either is a `FolderSource`, so a host finds out about a change as it does anywhere.
//
// An opened folder is how somebody's agent builds: it writes files there, and the page serves them. Neither
// knows of the other. The page puts into an empty folder what an agent needs to begin, keeps the guides there
// as they are to be, and writes down there what became of the last reading (`STATUS_FILE`), so that the agent
// need not be told what the page shows.

import { BLOCK_FILE, MAX_FILE_BYTES, MAX_PROGRAM_BYTES, guideFiles, readBlockFile } from '../host/HostFolder';
import type { FolderSource, Look, Unusable } from '../../systems/HostBlock';

// The page makes its guides as mv-host does, and comes to the host's files through here alone.
export { BLOCK_FILE, MAX_FILE_BYTES, MAX_PROGRAM_BYTES, guideFiles };

/** The bytes of a block's files by their paths. */
export type Files = ReadonlyMap<string, Uint8Array>;

/** Where the page writes how the folder stands, for whoever builds in it. No block names it, so it is never served. */
export const STATUS_FILE = 'block-status.txt';

type Found = { look: Look; bytes: Uint8Array } | { look: Look; unusable: Unusable };

const encoder = new TextEncoder();

/** The size a block.json gives, as x, y and z, or undefined if it is none. */
export function sizeIn(bytes: Uint8Array | undefined): [x: number, y: number, z: number] | undefined {
  const read = bytes && readBlockFile(bytes);
  return read && 'block' in read ? read.block.size : undefined;
}

export function blockErrors(bytes: Uint8Array | undefined): string[] {
  if (!bytes) return ['block.json is missing.'];
  const read = readBlockFile(bytes);
  return 'errors' in read ? read.errors : [];
}

/** The files a block.json names, or none if it is not in order. */
export function namedIn(bytes: Uint8Array): string[] {
  const read = readBlockFile(bytes);
  return 'block' in read ? read.block.files : [];
}

/** A block.json with another size and all else as it was. */
export function resized(bytes: Uint8Array, size: readonly [x: number, y: number, z: number]): Uint8Array {
  const block = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
  const text = JSON.stringify({ ...block, size: [...size] }, null, 2);
  // The three numbers stay on one line, as a person writes them.
  return encoder.encode(`${text.replace(/\[\s*(\d+),\s*(\d+),\s*(\d+)\s*\]/, '[$1, $2, $3]')}\n`);
}

/** Files as they are, kept by this page. */
export class KeptFolder implements FolderSource {
  readonly label: string;
  readonly #files = new Map<string, { bytes: Uint8Array; modified: number }>();
  #writes = 0;

  constructor(files: Files, label = 'this browser') {
    this.label = label;
    for (const [path, bytes] of files) this.set(path, bytes);
  }

  set(path: string, bytes: Uint8Array): void {
    this.#files.set(path, { bytes, modified: (this.#writes += 1) });
  }

  files(): Files {
    return new Map([...this.#files].map(([path, { bytes }]) => [path, bytes]));
  }

  async look(path: string): Promise<Look> {
    const file = this.#files.get(path);
    return file ? { modified: file.modified, length: file.bytes.length } : null;
  }

  async read(path: string, limit: number): Promise<Found> {
    const look = await this.look(path);
    const bytes = this.#files.get(path)?.bytes;
    if (!look || !bytes) return { look: null, unusable: { kind: 'not-found' } };
    return bytes.length > limit ? { look, unusable: { kind: 'too-long', length: bytes.length } } : { look, bytes };
  }
}

/** Why a file of an opened folder cannot be had, from what the browser threw. */
function unusable(error: unknown): Unusable {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotFoundError') return { kind: 'not-found' };
  if (name === 'TypeMismatchError') return { kind: 'not-a-file' };
  return { kind: name === 'NotAllowedError' ? 'permission-denied' : 'unreadable' };
}

/**
 * A folder of the person's computer, opened with `showDirectoryPicker`. The browser itself keeps to the rules of a
 * `FolderSource`: it follows no link out of the folder, and gives plain files alone.
 */
export class OpenedFolder implements FolderSource {
  readonly label: string;
  readonly handle: FileSystemDirectoryHandle;

  constructor(handle: FileSystemDirectoryHandle) {
    this.handle = handle;
    this.label = handle.name;
  }

  async #file(path: string): Promise<File> {
    const parts = path.split('/');
    let folder = this.handle;
    for (const part of parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part);
    return (await folder.getFileHandle(parts[parts.length - 1]!)).getFile();
  }

  async look(path: string): Promise<Look> {
    try {
      const file = await this.#file(path);
      return { modified: file.lastModified, length: file.size };
    } catch {
      return null;
    }
  }

  async read(path: string, limit: number): Promise<Found> {
    let look: Look = null;
    try {
      const file = await this.#file(path);
      look = { modified: file.lastModified, length: file.size };
      if (file.size > limit) return { look, unusable: { kind: 'too-long', length: file.size } };
      return { look, bytes: new Uint8Array(await file.arrayBuffer()) };
    } catch (error) {
      return { look, unusable: unusable(error) };
    }
  }

  /** Writes a file at the top of the folder. It fails if the browser or the person refuses. */
  async write(path: string, bytes: Uint8Array | string): Promise<void> {
    const out = await (await this.handle.getFileHandle(path, { create: true })).createWritable();
    await out.write(bytes as FileSystemWriteChunkType);
    await out.close();
  }

  /**
   * Puts a block's files into a folder that has none, those it lacks, and the guides for whoever builds there (`guide`).
   * It says whether the folder had a block already: then nothing of the block is written.
   */
  async furnish(block: Files, guides: Files): Promise<boolean> {
    const had = (await this.look(BLOCK_FILE)) !== null;
    for (const [path, bytes] of had ? [] : block) {
      if (path.includes('/') || (await this.look(path)) !== null) continue;
      await this.write(path, bytes);
    }
    await this.guide(guides);
    return had;
  }

  /** Writes each of the guides (`GUIDE_FILES` of ../host/HostFolder) whose file is not what it is to be, and nothing else. It gives the paths it wrote. */
  async guide(guides: Files): Promise<string[]> {
    const written: string[] = [];
    for (const [path, bytes] of guides) {
      const found = await this.read(path, bytes.length);
      if ('bytes' in found && found.bytes.length === bytes.length && found.bytes.every((byte, at) => byte === bytes[at])) continue;
      await this.write(path, bytes);
      written.push(path);
    }
    return written;
  }
}

/** The files of a folder that was picked with `<input webkitdirectory>` or dropped: a browser without `showDirectoryPicker` gives them once, and tells of no change. */
export async function filesPicked(list: Iterable<File>): Promise<{ label: string; files: Files } | undefined> {
  const byPath = new Map<string, File>();
  let label = 'a folder';
  for (const file of list) {
    const [top, ...rest] = (file.webkitRelativePath || file.name).split('/');
    if (rest.length > 0) label = top!;
    byPath.set(rest.length > 0 ? rest.join('/') : top!, file);
  }
  const blockFile = byPath.get(BLOCK_FILE);
  if (!blockFile) return undefined;
  const files = new Map([[BLOCK_FILE, new Uint8Array(await blockFile.arrayBuffer())]]);
  // What the block does not name is never served, and stays where it is.
  for (const path of namedIn(files.get(BLOCK_FILE)!)) {
    const file = byPath.get(path);
    if (file) files.set(path, new Uint8Array(await file.arrayBuffer()));
  }
  return { label, files };
}

/**
 * The folder a tab's host is given: one of the others, which can be put in the place of another while the host
 * runs. It also listens to the size its block.json gives, since a host is made for one size.
 */
export class TabFolder implements FolderSource {
  /** Hears the size of a block.json that was read, if it is one. */
  onsize: ((size: [x: number, y: number, z: number]) => void) | undefined;
  /** The folder that is read now. */
  source: FolderSource;

  constructor(source: FolderSource) {
    this.source = source;
  }

  get label(): string {
    return this.source.label;
  }

  look(path: string): Promise<Look> {
    return this.source.look(path);
  }

  async read(path: string, limit: number): Promise<Found> {
    const found = await this.source.read(path, limit);
    const size = path === BLOCK_FILE && 'bytes' in found ? sizeIn(found.bytes) : undefined;
    if (size) this.onsize?.(size);
    return found;
  }
}

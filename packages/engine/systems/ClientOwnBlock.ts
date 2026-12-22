// The person's own block, hosted by this very page for as long as it is open.
//
// The page is then two clients of one person. This world is the visitor's and stays what it is; beside it runs
// a host's world (../extras/tab/TabHost), which claims the ground and serves the files. The person sees their block
// because their visitor's half visits it, like everybody's.
//
// This system has the host made and ended, and what it serves: the files a block begins with, files this browser
// keeps, or a folder the person opened for the page (../extras/tab/TabFolder). It keeps the block in the browser
// (../extras/stores/OwnBlockStore), so that a page that is opened again puts it up again where it stood, and it says how
// the block stands, for the tablet (../ui/OwnBlockPanel) and, in an opened folder, for whoever builds there.
//
// One tab hosts. Two of one browser would be one device that takes its session from itself, again and again, so a
// tab hosts only while it holds a lock, and one that finds it held waits: it takes the block over when the
// other closes. Another computer of the same person is told apart by the nodes, and waited for in the same way.

import { System } from './System';
import { certify_device } from '../wasm/mv_client_web';
import type { WorldOptions } from '../World';
import type { World } from '../World';
import { exteriorReport } from '../extras/block/ExteriorDetail';
import { middleOf, sideFacingStart } from '../extras/block/BlockPlace';
import type { Box, Side } from '../extras/block/BlockPlace';
import { changeLibrary, entryOf, hostSeed, readBlock, readLibrary } from '../extras/stores/OwnBlockStore';
import type { BlockEntry, BlockLibrary, KeptBlock } from '../extras/stores/OwnBlockStore';
import { BLOCK_FILE, KeptFolder, MAX_FILE_BYTES, MAX_PROGRAM_BYTES, OpenedFolder, STATUS_FILE, TabFolder, blockErrors, filesPicked, namedIn, resized, sizeIn } from '../extras/tab/TabFolder';
import type { Files } from '../extras/tab/TabFolder';
import type { Transport } from '../extras/transport/Transport';
import { TabPreviews } from '../extras/tab/TabPreview';

/** What the page hands in for a person to host with. */
export interface OwnBlockOptions {
  /** Makes connections for the host, anew for each one: a transport is one client's. */
  transport(): Transport;
  /**
   * The files a block begins with, and the guides for whoever builds in a folder the page opens (`GUIDE_FILES` of
   * ../extras/host/HostFolder). They are asked for once somebody hosts, or has a folder opened.
   */
  kit(): Promise<{ block: Files; guides: Files }>;
  /**
   * The address of the check page (apps/web/src/runtime-check.ts), through which pictures of the block are taken into an
   * opened folder after each version that was put in force (../extras/tab/TabPreview). Left out, none are.
   */
  previewPage?: string;
}

/**
 * How the own block stands:
 *
 * * `none`: there is none.
 * * `down`: this browser keeps one, and it is not up.
 * * `starting`: the host was started, and the block does not stand yet.
 * * `up`: it stands, and this tab hosts it.
 * * `other-tab`, `other-computer`: it is hosted there. This tab takes it over when that ends.
 * * `failed`: the host could not be started. `said` is why.
 */
/**
 * How the person's block stands for this page. `own-host` is a block that this page does not put up and a host of the
 * same person serves, such as one started with a key file from `hostKey`: the page sees it in the world.
 */
export type OwnBlockState = 'none' | 'down' | 'starting' | 'up' | 'other-tab' | 'other-computer' | 'own-host' | 'failed';

/** A floor's width and depth and the height over it, in whole metres. */
type Size = [width: number, depth: number, height: number];

/** How the own block stands, for whoever shows it. */
export interface OwnBlockStatus {
  state: OwnBlockState;
  said?: string;
  /** Where it stands, is to stand or stood last. Left out for one that never did. */
  box?: Box;
  /** Its floor's width and depth and its height, in metres, if there is one. */
  size?: Size;
  /** How many people visit it, the person at this page not counted. */
  visitors: number;
  /** What its folder is called, if it has one, and whether the browser lets the page read it, or will ask the person first. */
  folder?: { label: string; open: 'open' | 'asks' | 'copied' };
  storageError?: string;
  /** The host has a working version even if a later edit was rejected. */
  serving: boolean;
  /** Detail available to nodes for the version being served, even after a rejected edit. */
  exterior?: ReturnType<typeof exteriorReport>;
  /** What is wrong with the files, a line for each. */
  wrong: string[];
  /** Why the inside of what is served failed as it ran here, if it did: nobody gets in then. */
  inside?: string;
}

/** What `ClientOwnBlock` emits. */
export interface OwnBlockEvents {
  /** Something of `status` may be another. */
  changed: [];
}

/** How long a key file from `hostKey` lets a host act for the person, in milliseconds: 90 days. */
export const HOST_KEY_MS = 90 * 24 * 60 * 60 * 1000;

/** The name of the lock a tab holds while it hosts. */
const LOCK = 'mv.own-block';
/** How long the goodbye of a host is waited for before the next one starts, in milliseconds. */
const GOODBYE_MS = 1_500;
/** How often this looks how things stand where nothing tells of a change, in seconds. */
const LOOK_SECONDS = 0.5;
/** How many lines of the program at the host are written into the folder. */
const LINES = 30;

/** The line of a program that says which side is the front, as the starter has it. */
const FRONT = /^(\s*(?:export )?const FRONT = )(['"])[+-][xz]\2/m;

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** The program's files with this side as the front, where one of them says so in the starter's way. */
export function withFront(files: Files, side: Side): Map<string, Uint8Array> {
  const turned = new Map(files);
  for (const [path, bytes] of files) {
    if (!path.endsWith('.js') || !FRONT.test(text(bytes))) continue;
    turned.set(path, new TextEncoder().encode(text(bytes).replace(FRONT, `$1$2${side}$2`)));
    break;
  }
  return turned;
}

const same = (one: Uint8Array | undefined, other: Uint8Array): boolean => one !== undefined && one.length === other.length && one.every((byte, at) => byte === other[at]);
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The own block as a system of the page. Without `ownBlock` among the world's options, or in safe mode, it does nothing. */
export class ClientOwnBlock extends System<OwnBlockEvents> {
  #options: OwnBlockOptions | undefined;
  #seed: WorldOptions['seed'];
  /** Whether a host of the person's own was found to serve the block at the last look. */
  #ownHost = false;
  /** A stopped tab host can still be listed for a moment, until the node reports its departure. */
  #tabKey?: string;

  /** The block as this browser keeps it. */
  #kept: KeptBlock | undefined;
  #index: BlockLibrary = { blocks: [] };
  #channel?: BroadcastChannel;
  #storageError = '';
  /** The folder the person opened, and whether the browser lets the page read it now. */
  #opened: { folder: OpenedFolder; granted: boolean } | undefined;
  /** What takes pictures of the block into the opened folder, once there is one and a check page to take them with. */
  #previews: { folder: OpenedFolder; takes: TabPreviews } | undefined;

  /**
   * The host that runs, and the folder it was given. Its world is asked how it hosts only once it has `started`:
   * starting reads the half's store first, and a world that was not initialised has nothing to say.
   */
  #host: { world: World; folder: TabFolder; stop(): void; started: boolean } | undefined;
  /** The number of the last change to who hosts what: whatever waited through another one is stale. */
  #turn = 0;
  #state: OwnBlockState = 'none';
  #said: string | undefined;
  #wrong: string[] = [];
  #lines: string[] = [];

  /** Gives the lock back, if this tab holds it. */
  #unlock: (() => void) | undefined;
  #waits: AbortController | undefined;

  #since = 0;
  #inside = '';
  #written = '';
  #visitors = 0;

  /** Whether somebody can host from this page. */
  get possible(): boolean {
    return this.#options !== undefined;
  }

  /** The key of the host in this tab, in hex, while one runs: what a node names its block by. */
  get key(): string | undefined {
    return this.#host?.world.network.key;
  }

  override init(options: WorldOptions): void {
    if (options.safemode) return;
    this.#options = options.ownBlock;
    this.#seed = options.seed;
  }

  override start(): void {
    if (!this.#options) return;
    this.world.network.on('ready', () => {
      if (typeof BroadcastChannel !== 'undefined') {
        this.#channel = new BroadcastChannel(LOCK);
        this.#channel.onmessage = () => void this.#recall();
      }
      void this.#recall();
    });
    this.world.network.on('worldChanged', () => this.#sameNodes());
  }

  /** The list holds no file bytes. Only the selected block is loaded into this page. */
  get blocks(): readonly BlockEntry[] {
    return this.#index.blocks;
  }

  get selected(): BlockEntry | undefined {
    return this.#kept && entryOf(this.#kept);
  }

  #save(): void {
    const kept = this.#kept;
    if (!kept) return;
    void changeLibrary(kept.id, kept).then((index) => {
      if (this.#kept === kept) this.#index = index;
    }).catch(() => {
      if (this.#kept !== kept) return;
      this.#storageError = 'This browser could not save the latest changes. Save a copy before closing.';
      this.emit('changed');
    });
  }

  async #recall(): Promise<void> {
    const turn = this.#turn;
    try {
      const { index, kept } = await readLibrary();
      if (turn !== this.#turn) return;
      this.#index = index;
      if (this.#host && this.#kept && this.#kept.id === kept?.id && kept.up) {
        this.#kept.name = kept.name;
        this.emit('changed');
        return;
      }
      await this.#load(kept);
      if (kept?.up && kept.box && this.#kept === kept) await this.#up();
    } catch (error) {
      this.#storageError = messageOf(error);
      this.emit('changed');
    }
  }

  /** Stop the old host before handing the next folder to this tab, including after a switch elsewhere. */
  async #load(kept?: KeptBlock): Promise<void> {
    const turn = ++this.#turn;
    this.#previews?.takes.destroy();
    this.#previews = undefined;
    this.#opened = undefined;
    this.#written = '';
    this.#lines = [];
    this.#wrong = [];
    this.#storageError = '';
    this.#kept = kept;
    await this.#end();
    if (turn !== this.#turn) return;
    this.#letGo();
    if (kept?.folder) {
      const granted = await allowed(kept.folder, false);
      if (turn !== this.#turn) return;
      this.#opened = { folder: new OpenedFolder(kept.folder), granted };
      void this.#guide();
    }
    if (kept) {
      this.#wrong = blockErrors(new Map(kept.files).get(BLOCK_FILE));
      if (kept.invalid && !this.#wrong.length) this.#wrong = ['The last check failed. Check the folder again before hosting.'];
    }
    this.#set(kept ? 'down' : 'none');
  }

  /** A cancelled picker or a failed save leaves the current block running. */
  async #switch(kept?: KeptBlock): Promise<void> {
    const previous = this.#kept;
    this.#index = await changeLibrary(previous?.id, kept);
    this.#channel?.postMessage('changed');
    await this.#load(kept);
  }

  async create(name: string): Promise<void> {
    if (!this.#options || !name.trim()) return;
    const { block } = await this.#options.kit();
    await this.#switch({ id: crypto.randomUUID(), name: name.trim(), files: [...block], up: false });
  }

  async select(id: string): Promise<void> {
    if (id === this.#kept?.id) return;
    const kept = await readBlock(id);
    kept.up = false;
    await this.#switch(kept);
  }

  async rename(name: string): Promise<void> {
    if (!this.#kept || !name.trim()) return;
    const kept = { ...this.#kept, name: name.trim() };
    this.#index = await changeLibrary(kept.id, kept);
    this.#kept = kept;
    this.#channel?.postMessage('changed');
    this.emit('changed');
  }

  async forget(): Promise<void> {
    const id = this.#kept?.id;
    if (!id) return;
    const remote = this.#state === 'other-tab';
    await this.#switch();
    const seed = typeof this.#seed === 'function' ? this.#seed() : this.#seed;
    if (seed) {
      const { forgetTabStore } = await import('../extras/tab/TabStore');
      // A hosting tab flushes the last program writes before it releases this lock.
      if (remote && navigator.locks) await navigator.locks.request(LOCK, () => forgetTabStore(seed, id));
      else await forgetTabStore(seed, id);
    }
  }

  async backup(): Promise<Blob> {
    const files = this.#kept?.files;
    if (!files) throw new Error('No block is selected.');
    const { zipSync } = await import('three/addons/libs/fflate.module.js');
    return new Blob([new Uint8Array(zipSync(Object.fromEntries(files), { level: 0 }))], { type: 'application/zip' });
  }

  /** Keep imports separate even if two folders happen to have the same name. */
  async #import(label: string, files: Files, folder?: FileSystemDirectoryHandle): Promise<void> {
    if (!files.has(BLOCK_FILE)) throw new Error('Choose a folder containing block.json.');
    await this.#switch({
      id: crypto.randomUUID(), name: label, files: [...files], folder, label, up: false,
      invalid: !sizeIn(files.get(BLOCK_FILE)),
    });
  }

  status(): OwnBlockStatus {
    const hosting = this.#host?.started ? this.#host.world.hosting.status() : undefined;
    const label = this.#opened?.folder.label ?? this.#kept?.label;
    const me = this.world.network.key;
    const size = sizeIn(new Map(this.#kept?.files).get(BLOCK_FILE));
    const elsewhere = this.#state === 'down' || this.#state === 'none' ? this.#elsewhere() : undefined;
    return {
      state: elsewhere ? 'own-host' : this.#state,
      ...(this.#said ? { said: this.#said } : {}),
      ...(elsewhere ? { box: elsewhere } : this.#kept?.box ? { box: this.#kept.box } : {}),
      ...(size ? { size: [size[0], size[2], size[1]] } : {}),
      visitors: hosting?.visitors.filter((peer) => peer !== me).length ?? 0,
      ...(label === undefined ? {} : { folder: { label, open: this.#opened ? (this.#opened.granted ? 'open' : 'asks') : 'copied' } as const }),
      storageError: this.#storageError,
      serving: !!this.#host?.started && !!this.#host.world.hosting.program(),
      exterior: exteriorReport(hosting?.outside?.compressedBytes),
      wrong: this.#wrong,
      ...(this.#inside ? { inside: this.#inside } : {}),
    };
  }

  /** Puts the block up in this box, with this side as the front: the block there is, or the one everybody begins with. */
  async place(box: Box, side: Side): Promise<void> {
    if (!this.#options) return;
    const turn = (this.#turn += 1);
    this.#set('starting');
    const size = [box[2], box[4], box[3]] as const;
    try {
      const opened = this.#opened?.granted ? this.#opened.folder : undefined;
      const files: Files = new Map(this.#kept?.files ?? (await this.#options.kit()).block);
      const current = opened ? new Map(await this.#read(opened, files)) : files;
      const turned = withFront(current, side);
      const blockFile = turned.get(BLOCK_FILE);
      if (!blockFile || !sizeIn(blockFile)) throw new Error(`${BLOCK_FILE} is not in order, so the block cannot be given its size`);
      if (String(sizeIn(blockFile)) !== String(size)) turned.set(BLOCK_FILE, resized(blockFile, size));
      // Only what is another is written into somebody's folder.
      if (opened) for (const [path, bytes] of turned) if (!same(current.get(path), bytes)) await opened.write(path, bytes);
      if (turn !== this.#turn) return;
      if (!this.#kept) {
        const first = { id: crypto.randomUUID(), name: 'My block', files: [...turned], box, up: true };
        this.#index = await changeLibrary(undefined, first);
        this.#kept = first;
        this.#channel?.postMessage('changed');
      } else {
        this.#kept = { ...this.#kept, files: [...turned], box, up: true };
        this.#save();
      }
    } catch (error) {
      if (turn === this.#turn) this.#set('failed', messageOf(error));
      return;
    }
    await this.#up();
  }

  /** Where a block of this person stands that a host of theirs other than this page serves, as the nodes list it. */
  #elsewhere(): Box | undefined {
    const me = this.world.network.identity;
    if (me === undefined) return undefined;
    for (const block of this.world.entities.blocks.values()) {
      if (block.owner === me && block.host !== this.#tabKey) return [block.min.x, block.min.z, block.size.x, block.size.z, block.size.y];
    }
    return undefined;
  }

  /**
   * A key file for a host of the person's own (apps/host/src/key.ts): a new device seed, and a certificate for its key
   * signed with the person's root seed, good for `HOST_KEY_MS`. A host started with it is the person, and the root seed
   * stays in this page. Whoever has the file can act as the person until it runs out, so it goes to nobody else.
   */
  hostKey(): { text: string; expires: number } {
    const seed = this.#seed;
    const rootSeed = typeof seed === 'function' ? seed() : seed;
    if (!rootSeed) throw new Error('This page does not know who you are');
    const deviceSeed = crypto.getRandomValues(new Uint8Array(32));
    const expires = Date.now() + HOST_KEY_MS;
    const certificate = certify_device(rootSeed, deviceSeed, expires);
    const hex = Array.from(deviceSeed, (byte) => byte.toString(16).padStart(2, '0')).join('');
    let base64 = '';
    for (let at = 0; at < certificate.length; at += 0x8000) base64 += String.fromCharCode(...certificate.subarray(at, at + 0x8000));
    const day = new Date(expires).toISOString().slice(0, 10);
    const text = [
      `# A key for a host of yours, made on ${location.host}. It acts as you until ${day}.`,
      '# Keep it secret. Whoever has it can take your block. The default path is ~/.config/metaverse/host.key.',
      '# Use mode 600 on Linux and macOS or private NTFS permissions on Windows.',
      `device ${hex}`,
      `certificate ${btoa(base64)}`,
      '',
    ].join('\n');
    return { text, expires };
  }

  /** Puts the block up again where it stood. */
  async putUp(): Promise<void> {
    if (!this.#kept?.box) return;
    this.#kept.up = true;
    this.#index = await changeLibrary(this.#kept.id, this.#kept);
    this.#channel?.postMessage('changed');
    await this.#up();
  }

  /** Takes the block down. Its files and its place are kept, though somebody else may take the ground. */
  async takeDown(): Promise<void> {
    this.#turn += 1;
    if (this.#kept) {
      this.#kept.up = false;
      try {
        this.#index = await changeLibrary(this.#kept.id, this.#kept);
      } catch {
        this.#storageError = 'This browser could not save the change. The block may come back on reload.';
      }
    }
    await this.#end();
    this.#letGo();
    this.#set(this.#kept ? 'down' : 'none');
    this.#channel?.postMessage('changed');
  }

  /** Whether this browser opens folders for a page, and the page hears of changes there. */
  get opensFolders(): boolean {
    return 'showDirectoryPicker' in globalThis;
  }

  /**
   * Has the person pick a folder, and serves what is in it from now on. One without a block is given the files the
   * block has now. Every folder is given the guides that tell an agent how to go on. It has to be called from a click.
   * With separate, keep the selected block intact and import an existing folder. False if the person picked none.
   */
  async openFolder(separate = false): Promise<boolean> {
    const options = this.#options;
    if (!options) return false;
    const turn = this.#turn;
    let handle: FileSystemDirectoryHandle;
    try {
      handle = await pick({ id: 'mv-block', mode: 'readwrite' });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return false;
      throw error;
    }
    if (turn !== this.#turn) return false;
    const folder = new OpenedFolder(handle);
    if (separate) {
      const files = await this.#read(folder, new Map());
      if (turn !== this.#turn) return false;
      await this.#import(folder.label, files, handle);
      return true;
    }
    const { block, guides } = await options.kit();
    if (turn !== this.#turn) return false;
    await folder.furnish(new Map(this.#kept?.files ?? block), guides);
    if (turn !== this.#turn) return false;
    this.#written = '';
    await this.#use({ folder, granted: true });
    return true;
  }

  /** Asks the person for the folder again that this browser keeps and may not read any more. It has to be called from a click. */
  async reopen(): Promise<boolean> {
    const opened = this.#opened;
    if (!opened || !(await allowed(opened.folder.handle, true))) return false;
    if (this.#opened !== opened) return false;
    await this.#use({ folder: opened.folder, granted: true });
    return true;
  }

  /** Serves the files of a folder as they are now. This is for a browser that does not let a page watch one. False if there is no block in it. */
  async takeFiles(list: Iterable<File>, separate = false): Promise<boolean> {
    const turn = this.#turn;
    const picked = await filesPicked(list);
    if (!picked || turn !== this.#turn) return false;
    const kept = this.#kept;
    if (!kept || separate) {
      await this.#import(picked.label, picked.files);
      return true;
    }
    this.#opened = undefined;
    const { folder: _, ...rest } = kept;
    this.#kept = { ...rest, label: picked.label };
    this.#serve(new KeptFolder(picked.files, picked.label));
    if (!this.#host) this.#offlineFiles(picked.files);
    this.#save();
    this.emit('changed');
    return true;
  }

  #offlineFiles(files: Files): void {
    if (!this.#kept) return;
    this.#wrong = blockErrors(files.get(BLOCK_FILE));
    this.#kept.invalid = this.#wrong.length > 0;
    this.#kept.files = [...files];
  }

  /** Goes on with this folder in place of what was served. */
  async #use(opened: { folder: OpenedFolder; granted: boolean }): Promise<void> {
    this.#previews?.takes.destroy();
    this.#previews = undefined;
    this.#opened = opened;
    const { folder } = opened;
    if (this.#kept) {
      this.#kept = { ...this.#kept, folder: folder.handle, label: folder.label };
      this.#serve(folder);
      if (!this.#host) {
        const files = await this.#read(folder, new Map(this.#kept.files));
        if (this.#opened !== opened) return;
        this.#offlineFiles(files);
      }
    } else {
      const files = await this.#read(folder, new Map());
      if (this.#opened === opened) await this.#import(folder.label, files, folder.handle);
      return;
    }
    this.#save();
    this.emit('changed');
    void this.#guide();
    // A folder that holds the version served has no new one to load: its pictures are taken now.
    if (opened.granted) this.#picture();
  }

  /**
   * Puts this page's guides into the opened folder, each that is not what this page has: AGENTS.md, CLAUDE.md and
   * program.d.ts. They are the page's, so nobody is asked. Nothing else of the folder is written.
   */
  async #guide(): Promise<void> {
    const opened = this.#opened;
    if (!opened?.granted || !this.#options) return;
    try {
      const { guides } = await this.#options.kit();
      if (opened === this.#opened) await opened.folder.guide(guides);
    } catch {
      // A folder the page may not write to now keeps what it has, and is given them when it is opened again.
    }
  }

  /** The block's files as they lie in a folder, or `otherwise` if there is no block to be read there. */
  async #read(folder: OpenedFolder, otherwise: Files): Promise<Files> {
    const first = await folder.read(BLOCK_FILE, MAX_FILE_BYTES);
    if (!('bytes' in first)) return otherwise;
    const files = new Map([[BLOCK_FILE, first.bytes]]);
    let remaining = MAX_PROGRAM_BYTES;
    for (const path of namedIn(first.bytes)) {
      const file = await folder.read(path, Math.min(MAX_FILE_BYTES, remaining));
      if ('bytes' in file) {
        files.set(path, file.bytes);
        remaining -= file.bytes.length;
      }
    }
    return files;
  }

  /** Hands the host that runs another folder. */
  #serve(source: TabFolder['source']): void {
    if (!this.#host) return;
    this.#host.folder.source = source;
    void this.#host.world.hosting.reload();
  }

  /** Starts a host for what is kept, in place of one that runs, once this tab may host. */
  async #up(): Promise<void> {
    const turn = (this.#turn += 1);
    this.#set('starting');
    await this.#end();
    if (turn !== this.#turn || !(await this.#mayHost(turn)) || turn !== this.#turn) return;
    const box = this.#kept!.box!;
    await this.#run(turn, { size: [box[2], box[3], box[4]], near: middleOf(box), before: box });
  }

  async #run(turn: number, place: { size: Size; near: [x: number, z: number]; before: Box }): Promise<void> {
    const kept = this.#kept!;
    const seed = this.#seed;
    const rootSeed = typeof seed === 'function' ? seed() : seed;
    if (!rootSeed) return this.#set('failed', 'this page does not know who the person is');
    // Most people never host: what it takes is loaded by the first who does.
    const parts = await Promise.all([import('../extras/tab/TabHost'), import('../extras/tab/TabCheck')]).catch(() => undefined);
    if (turn !== this.#turn) return;
    if (!parts) return this.#set('failed', 'this page could not be loaded whole: load it again');
    const [{ createTabHost }, { tabCheck }] = parts;
    const folder = new TabFolder(this.#opened?.granted ? this.#opened.folder : new KeptFolder(new Map(kept.files)));
    const { graphics } = this.world;
    const webgpu = (graphics.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend;
    const host = createTabHost({
      blockId: kept.id,
      transport: this.#options!.transport(),
      identity: { rootSeed, deviceSeed: hostSeed() },
      folder,
      place,
      check: tabCheck(() => (webgpu ? 'webgpu' : 'webgl2')),
    });
    const { world } = host;
    const { hosting, hostPrograms } = world;
    this.#host = { world, folder, stop: host.stop, started: false };
    this.#wrong = [];
    this.#lines = [];
    const mine = (): boolean => this.#host?.world === world;

    // A host is made for one size. A block.json that gives another one has the block put up anew, around where it stands.
    folder.onsize = (size) => {
      const [width, depth, height] = [size[0], size[2], size[1]];
      if (!mine() || (width === place.size[0] && depth === place.size[1] && height === place.size[2])) return;
      folder.onsize = undefined;
      setTimeout(() => void this.#resize([width, depth, height], world));
    };
    hosting.on('placed', ({ box }) => {
      if (!mine() || !this.#kept) return;
      this.#kept.box = [...box];
      this.#save();
      this.#set('up');
    });
    hosting.on('claimRefused', (why) => {
      if (!mine()) return;
      if (why === 'identity-hosting') this.#set('other-computer');
      else if (why !== 'taken') this.#set('failed', `the nodes refuse the ground: ${why}`);
    });
    hosting.on('sceneLoaded', () => {
      if (!mine()) return;
      this.#wrong = [];
      void this.#remember(folder);
      this.#picture();
    });
    hosting.on('folderFailed', (lines) => {
      if (!mine()) return;
      this.#wrong = lines;
      if (this.#kept) {
        this.#kept.invalid = !hosting.program();
        this.#save();
      }
      this.emit('changed');
    });
    const said = (line: string): void => {
      this.#lines.push(line);
      if (this.#lines.length > LINES) this.#lines.shift();
    };
    hostPrograms.on('log', (_epoch, level, line) => said(`${['log', 'warn', 'error'][level] ?? 'log'}: ${line}`));
    hostPrograms.on('ended', (_epoch, why, message) => why !== 'replaced' && said(`ended (${why}): ${message}`));

    try {
      await host.start();
      if (turn !== this.#turn || !mine()) return;
      this.#host!.started = true;
      this.#sameNodes();
    } catch (error) {
      if (!mine()) return;
      await this.#end();
      this.#set('failed', messageOf(error));
    }
  }

  /** Ends this host and starts one of another size, nearest to where the block stands. */
  async #resize(size: Size, of: World): Promise<void> {
    if (this.#host?.world !== of || !this.#kept?.box) return;
    const turn = (this.#turn += 1);
    const { box } = this.#kept;
    this.#set('starting');
    await this.#end();
    if (turn === this.#turn) await this.#run(turn, { size, near: middleOf(box), before: box });
  }

  /** Keeps the files that were just put in force, for when the folder is not to be had. */
  async #remember(folder: TabFolder): Promise<void> {
    const host = this.#host;
    const program = host?.world.hosting.program();
    const blockFile = await folder.source.read(BLOCK_FILE, 1024 * 1024);
    if (!program || host !== this.#host || !this.#kept || !('bytes' in blockFile) || !sizeIn(blockFile.bytes)) return;
    this.#kept.invalid = false;
    this.#kept.files = [[BLOCK_FILE, blockFile.bytes], ...program.files];
    this.#save();
    this.emit('changed');
  }

  /** Has pictures taken of the version that is served, into the folder that is opened, if there are both. */
  #picture(): void {
    const program = this.#host?.world.hosting.program();
    if (program) this.#preview()?.request({ size: program.size, main: program.main, files: program.files, front: sideFacingStart(program.box) });
  }

  /** What takes pictures into the folder that is opened now, if one is and the page has a check page. */
  #preview(): TabPreviews | undefined {
    const opened = this.#opened;
    const page = this.#options?.previewPage;
    if (!opened?.granted || !page) return undefined;
    if (this.#previews?.folder !== opened.folder) {
      this.#previews?.takes.destroy();
      const { folder } = opened;
      const read = async (path: string): Promise<Uint8Array | undefined> => {
        const found = await folder.read(path, 64 * 1024);
        return 'bytes' in found ? found.bytes : undefined;
      };
      const takes = new TabPreviews({ read, write: (path, bytes) => folder.write(path, bytes) }, page, () => void this.#write());
      this.#previews = { folder, takes };
    }
    return this.#previews.takes;
  }

  /** The host goes by the list of nodes and the areas this page goes by. A page that found its one node by itself has no list. */
  #sameNodes(): void {
    const nodes = this.world.network.nodes();
    if (!this.#host?.started || nodes.length === 0 || nodes.some(({ url }) => !url)) return;
    this.#host.world.network.setNodes(nodes.map(({ id, url }) => ({ id, url })), this.world.network.areas());
  }

  /** Ends the host that runs, if one does, and waits until it has said goodbye. */
  async #end(): Promise<void> {
    const host = this.#host;
    if (this.key) this.#tabKey = this.key;
    this.#host = undefined;
    this.#inside = '';
    if (!host) return;
    host.folder.onsize = undefined;
    host.stop();
    await Promise.race([host.world.hosting.left(), new Promise((done) => setTimeout(done, GOODBYE_MS))]);
  }

  /** Resolves once this tab holds the lock, to true, or to false if it gave up waiting for it. A browser without locks has no second tab to mind. */
  async #mayHost(turn: number): Promise<boolean> {
    if (this.#unlock || !navigator.locks) return true;
    const take = (options: LockOptions): Promise<boolean> =>
      new Promise((resolve) => {
        navigator.locks
          .request(LOCK, options, (lock) => {
            resolve(lock !== null);
            return lock === null ? undefined : new Promise<void>((done) => (this.#unlock = done));
          })
          .catch(() => resolve(false));
      });
    if (await take({ ifAvailable: true })) return true;
    if (turn !== this.#turn) return false;
    this.#set('other-tab');
    this.#waits?.abort();
    this.#waits = new AbortController();
    if (!(await take({ signal: this.#waits.signal })) || turn !== this.#turn) return false;
    // The other tab has gone on building meanwhile, or has taken the block down.
    const { index, kept } = await readLibrary();
    if (turn !== this.#turn) return false;
    this.#index = index;
    if (!kept || kept.id !== this.#kept?.id) {
      await this.#load(kept);
      if (kept?.up && kept.box) void this.#up();
      return false;
    }
    const granted = kept.folder && await allowed(kept.folder, false);
    if (turn !== this.#turn) return false;
    this.#kept = kept;
    this.#opened = kept.folder ? { folder: new OpenedFolder(kept.folder), granted: !!granted } : undefined;
    if (!kept.up || !kept.box) {
      this.#letGo();
      this.#set('down');
      return false;
    }
    return true;
  }

  #letGo(): void {
    this.#waits?.abort();
    this.#waits = undefined;
    this.#unlock?.();
    this.#unlock = undefined;
  }

  #set(state: OwnBlockState, said?: string): void {
    this.#state = state;
    this.#said = said;
    this.emit('changed');
  }

  /** Looks twice a second how the block is here, at the page that visits it, and whether somebody would be left in the street if the page were closed. */
  override postTick(): void {
    this.#since += this.world.delta;
    if (this.#since < LOOK_SECONDS || !this.#options) return;
    this.#since = 0;
    const key = this.key;
    const inside = key === undefined ? undefined : this.world.interiors.list().find(({ host }) => host === key);
    const failed = inside?.state === 'failed' ? inside.report : '';
    if (failed !== this.#inside) {
      this.#inside = failed;
      this.emit('changed');
    }
    // Repairing a file can produce the same manifest. In that case there is no new scene event.
    if (this.#wrong.length && this.#host?.started && this.#host.world.hosting.program() && !this.#host.world.hosting.status().folderErrors.length) {
      this.#wrong = [];
      void this.#remember(this.#host.folder);
    }
    const { visitors, state } = this.status();
    if ((state === 'own-host') !== this.#ownHost) {
      this.#ownHost = state === 'own-host';
      this.emit('changed');
    }
    if (visitors !== this.#visitors) {
      this.#visitors = visitors;
      if (visitors) addEventListener('beforeunload', this.#leaving);
      else removeEventListener('beforeunload', this.#leaving);
      this.emit('changed');
    }
    void this.#write();
  }

  /** The browser asks the person whether to leave, in words of its own. */
  readonly #leaving = (event: BeforeUnloadEvent): void => event.preventDefault();

  /** Writes into the opened folder how the block stands, for whoever builds there and does not see this page. */
  async #write(): Promise<void> {
    const opened = this.#opened;
    if (!opened?.granted || !this.#host) return;
    const { state, box, wrong, inside, serving, exterior } = this.status();
    const lines = [
      wrong.length ? (serving ? 'NOT IN ORDER: the version before is still served' : 'NOT IN ORDER: no version is served')
        : inside ? 'NOT IN ORDER: this version is served, and nobody can get in'
        : state === 'up' ? 'OK: this version is served' : 'WAITING: the block does not stand yet',
      ...wrong.map((line) => `  ${line}`),
      ...(inside ? [`  inside: ${inside}`] : []),
      ...(exterior && !wrong.length ? [exterior.text] : []),
      ...(box && state === 'up' ? [`stands at: x ${box[0]} to ${box[0] + box[2]}, z ${box[1]} to ${box[1] + box[3]}, ${box[4]} m high`, `the start of the world is towards: ${sideFacingStart(box)}`] : []),
      ...(this.#lines.length ? ['the program at the host said:', ...this.#lines.map((line) => `  ${line}`)] : []),
      ...(this.#previews?.takes.said ? [this.#previews.takes.said] : []),
      '',
    ];
    const status = lines.join('\n');
    if (status === this.#written) return;
    this.#written = status;
    try {
      await opened.folder.write(STATUS_FILE, status);
    } catch {
      // The person may have taken the folder back: what was served is kept, and they are asked when they next say so.
      opened.granted = await allowed(opened.folder.handle, false);
      this.emit('changed');
    }
  }

  override destroy(): void {
    this.#turn += 1;
    this.#channel?.close();
    removeEventListener('beforeunload', this.#leaving);
    this.#previews?.takes.destroy();
    void this.#end();
    this.#letGo();
  }
}

type Permitted = { queryPermission?(of: { mode: 'readwrite' }): Promise<PermissionState>; requestPermission?(of: { mode: 'readwrite' }): Promise<PermissionState> };

/** Whether the page may read and write this folder, having the browser ask the person if it has to and `ask` says so. */
async function allowed(handle: FileSystemDirectoryHandle, ask: boolean): Promise<boolean> {
  const { queryPermission, requestPermission } = handle as Permitted;
  try {
    if ((await queryPermission?.call(handle, { mode: 'readwrite' })) === 'granted') return true;
    return ask && (await requestPermission?.call(handle, { mode: 'readwrite' })) === 'granted';
  } catch {
    return false;
  }
}

const pick = (options: object): Promise<FileSystemDirectoryHandle> =>
  (globalThis as unknown as { showDirectoryPicker(options: object): Promise<FileSystemDirectoryHandle> }).showDirectoryPicker(options);

declare module '../World' {
  interface Systems {
    ownBlock: ClientOwnBlock;
  }
  interface WorldOptions {
    /** What a person hosts a block of their own with, from this page. Left out, nobody does. */
    ownBlock?: OwnBlockOptions;
  }
}

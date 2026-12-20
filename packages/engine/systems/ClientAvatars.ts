// Only Wear shares a drawing. A bad save leaves the last good preview and the worn avatar alone.
import { System } from './System';
import { compileAvatar, DESIGN_BYTES, TRIANGLES, unpackAvatar, type Design } from '../extras/avatar/AvatarDesign';
import { AVATAR_FILE_LIMIT, avatarBuilder, avatarGuide, starterAvatar } from '../extras/avatar/AvatarKit';
import { portrait } from '../extras/avatar/AvatarPortrait';
import { OpenedFolder } from '../extras/tab/TabFolder';

const KEY = 'lobby.avatar';
const FILE = 'avatar.json';
const STATUS = 'avatar-status.txt';
const views = ['front', 'side', 'back'];
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

async function png(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve));
  if (!blob) throw new Error('Could not save avatar preview.');
  return new Uint8Array(await blob.arrayBuffer());
}

export class ClientAvatars extends System<{ changed: [] }> {
  #folder?: OpenedFolder;
  #timer?: ReturnType<typeof setTimeout>;
  #last?: string | null;
  #worn?: Design;
  draft?: Design;
  error = '';
  warning = '';

  get folder(): string | undefined { return this.#folder?.label; }
  get worn(): Design | undefined { return this.#worn; }

  start(): void {
    const { network, entities, account } = this.world;
    // About is replaced as a whole, including when the name or avatar is removed.
    network.on('peerAbout', (peer, statement) => {
      const avatar = entities.people.get(peer)?.avatar;
      if (!avatar) return;
      let code: unknown;
      try { code = JSON.parse(new TextDecoder().decode(statement))?.avatar; } catch { /* Withdrawn. */ }
      if (code !== avatar.design?.code) avatar.wear(unpackAvatar(code));
    });
    network.on('ready', () => entities.player.avatar?.wear(this.#worn));
    try { this.#worn = unpackAvatar(localStorage.getItem(KEY)); } catch { /* Session only. */ }
    if (this.#worn) {
      this.draft = this.#worn;
      account.setAvatar(this.#worn.code);
      entities.player.avatar?.wear(this.#worn);
      this.emit('changed');
    }
  }

  wear(design?: Design): void {
    this.#worn = design;
    this.world.entities.player.avatar?.wear(design);
    this.world.account.setAvatar(design?.code);
    this.warning = '';
    try {
      if (design) localStorage.setItem(KEY, design.code);
      else localStorage.removeItem(KEY);
    } catch {
      this.warning = 'Could not save the choice for next time.';
    }
    this.emit('changed');
  }

  async open(): Promise<void> {
    const picker = globalThis as unknown as { showDirectoryPicker(options: object): Promise<FileSystemDirectoryHandle> };
    const handle = await picker.showDirectoryPicker({ id: 'mv-avatar', mode: 'readwrite' });
    const folder = new OpenedFolder(handle);
    // Never replace a project's instructions or previews when the wrong directory is picked.
    const entries = (handle as FileSystemDirectoryHandle & { keys(): AsyncIterableIterator<string> }).keys();
    const existing = !(await entries.next()).done;
    if (existing && !(await folder.look(FILE))) throw new Error('Choose an empty folder or one containing avatar.json.');
    if (!existing) {
      await folder.write(FILE, starterAvatar);
      await folder.write('build.mjs', avatarBuilder);
    } else if (!(await folder.look(STATUS))) {
      for (const view of views) {
        if (await folder.look(`preview-${view}.png`)) throw new Error('Choose a separate avatar folder so your pictures stay intact.');
      }
    }
    for (const path of ['AGENTS.md', 'CLAUDE.md']) {
      if (!(await folder.look(path))) await folder.write(path, avatarGuide);
    }
    this.disconnect();
    this.#folder = folder;
    await this.#check(folder);
  }

  disconnect(): void {
    clearTimeout(this.#timer);
    this.#folder = undefined;
    this.#last = undefined;
    this.draft = this.#worn;
    this.error = this.warning = '';
    this.emit('changed');
  }

  async importFile(file: File): Promise<void> {
    if (file.size > AVATAR_FILE_LIMIT) throw new Error('avatar.json must be at most 32 KiB.');
    const design = compileAvatar(JSON.parse(await file.text()));
    this.disconnect();
    this.draft = design;
    this.emit('changed');
  }

  async #check(folder: OpenedFolder): Promise<void> {
    try {
      const read = await folder.read(FILE, AVATAR_FILE_LIMIT);
      if (folder !== this.#folder) return;
      const text = 'bytes' in read ? new TextDecoder().decode(read.bytes) : undefined;
      if ((text ?? null) === this.#last) return;
      this.#last = text ?? null;
      this.error = this.warning = '';
      try {
        if (text === undefined) throw new Error('Cannot read avatar.json. Check access and the 32 KiB file limit.');
        this.draft = compileAvatar(JSON.parse(text));
      } catch (error) {
        this.error = message(error);
      }
      this.emit('changed');
      if (!this.error && this.draft) {
        for (const [i, view] of views.entries()) {
          const bytes = await png(portrait(this.draft, i * Math.PI / 2, 384));
          if (folder !== this.#folder) return;
          await folder.write(`preview-${view}.png`, bytes);
        }
      }
      if (folder === this.#folder) {
        const report = this.error ? 'REJECTED\n' + this.error : `OK\n${this.draft!.triangles} / ${TRIANGLES} triangles, ${this.draft!.bytes} / ${DESIGN_BYTES} packed bytes`;
        await folder.write(STATUS, report + '\n' + new Date().toISOString() + '\n');
      }
    } catch (error) {
      if (folder !== this.#folder) return;
      this.warning = 'Reopen the folder to resume feedback. ' + message(error);
      this.emit('changed');
    } finally {
      if (folder === this.#folder) this.#timer = setTimeout(() => void this.#check(folder), 1200);
    }
  }

  destroy(): void {
    clearTimeout(this.#timer);
    this.#folder = undefined;
  }
}

declare module '../World' {
  interface Systems {
    avatars: ClientAvatars;
  }
}

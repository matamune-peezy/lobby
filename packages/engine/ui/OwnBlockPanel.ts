import type { World } from '../World';
import type { OwnBlockStatus } from '../systems/ClientOwnBlock';

const position = (box: NonNullable<OwnBlockStatus['box']>) => `X ${box[0] + box[2] / 2} · Z ${box[1] + box[3] / 2}`;

const get = (id: string) => document.getElementById(id)!;

function text(node: Element, value: string): void {
  if (node.textContent !== value) node.textContent = value;
}

/**
 * What the person hands to their agent, which knows nothing yet. A page is never told where on the computer a folder
 * is that was opened for it, only what it is called, so the agent is told how to find it.
 */
export function forAgent({ box, size, folder }: OwnBlockStatus): string {
  return [
    `Build my block in Lobby, a shared 3D world at ${location.origin}, where people walk around and visit each other's places.`,
    '',
    `Its files are in a folder named "${folder!.label}" on this computer. If that is not where you are now, find it: it holds block.json, main.js, AGENTS.md and block-status.txt. Ask me if there are several.`,
    '',
    'Read AGENTS.md there first. Scan the Block API index before planning and look up the relevant tags in program.d.ts. My browser serves the folder, so there is nothing to install or start. What you save is up a second or two later. After each save, read block-status.txt to see whether it was taken.',
    '',
    `The block is ${size![0]} m wide (x), ${size![1]} m deep (z) and ${size![2]} m high${box ? `, and stands around x ${box[0] + box[2] / 2}, z ${box[1] + box[3] / 2}` : ''}.`,
    '',
    'If I have not said below what I want, ask me. Then build a first version, have me look, and go on from there.',
    '',
    'What I want: ',
  ].join('\n');
}

/** Instructions to go with the downloaded host key. A renewal keeps the existing host and its files. */
export function forHost({ state, box, folder }: OwnBlockStatus, file: string, expires: number): string {
  const skill = `${location.origin}/agent/SKILL.md`;
  const key = `Use the new "${file}" from my downloads. It acts as me until ${new Date(expires).toISOString().slice(0, 10)}. Follow “The key” in docs/build.md for the host account’s path and permissions. Never print, paste or commit the key. Verify the installed key before removing the downloaded copy.`;
  if (state === 'own-host') {
    return [
      `Read ${skill} and renew the key for my existing Lobby host. Keep the same folder, size, location and startup settings.`,
      key,
      'Check that both keys belong to the same identity before replacing the old key. Restart the existing host and verify the block is live in the same place.',
    ].join('\n\n');
  }
  const [x, z, width, depth, height] = box!;
  return [
    `Read ${skill} and keep my Lobby block online when my browser is closed. If I haven’t said where to run it, ask me first. I can use a Linux, macOS or Windows computer or a VPS.`,
    key,
    `Install the key before the first start. Copy my folder "${folder?.label ?? 'my block'}" into a new folder under blocks/ on the host. Keep it ${width} m wide (x), ${depth} m deep (z) and ${height} m high. Start it with --corner ${x},${z} every time.`,
    'If this tab is hosting, wait until the new host reports that another host of this identity has a block. Then tell me to press "Take it down" on the Block page. Check the location and send me the visit link.',
  ].join('\n\n');
}

/** The tablet's page about the person's own block: how it stands, where it goes and what is in it. What it does is ClientOwnBlock's. */
export class OwnBlockPanel {
  #separate = false;
  #displayed?: string;
  readonly #state = get('own-state');
  readonly #note = get('own-note');
  readonly #place = get('own-place');
  readonly #up = get('own-up');
  readonly #down = get('own-down');
  readonly #folder = get('own-folder');
  readonly #files = get('own-files');
  readonly #again = get('own-again');
  readonly #agent = get('own-agent');
  readonly #message = get('own-message') as HTMLTextAreaElement;
  readonly #wrong = get('own-wrong');
  readonly #said = get('own-said');
  readonly #picked = get('own-picked') as HTMLInputElement;
  readonly #online = get('own-online');
  readonly #onlinePart = get('own-online-part');
  readonly #onlineNote = get('own-online-note');
  readonly #onlineMessage = get('own-online-message') as HTMLTextAreaElement;
  readonly #onlineSaid = get('own-online-said');
  readonly #unsubscribe: () => void;

  /** `close` puts the tablet away. */
  constructor(readonly world: World, close: () => void) {
    const { ownBlock, placing } = world;
    this.#manager();
    this.#place.onclick = () => {
      close();
      const { size } = ownBlock.status();
      placing.begin({ ...(size ? { size } : {}), ...(ownBlock.key ? { moves: ownBlock.key } : {}), done: (box, side) => void ownBlock.place(box, side) });
      // The mouse points from now on, without another click.
      if (!document.body.classList.contains('touch')) {
        (world.graphics.renderer.domElement.requestPointerLock() as Promise<void> | undefined)?.catch(() => {});
      }
    };
    this.#up.onclick = () => this.#try(() => ownBlock.putUp());
    this.#down.onclick = () => this.#try(() => ownBlock.takeDown());
    this.#folder.onclick = () => {
      this.#separate = false;
      if (ownBlock.opensFolders) this.#try(async () => {
        if (await ownBlock.openFolder() && ownBlock.status().size) await this.#copy();
      });
      else this.#picked.click();
    };
    this.#again.onclick = () => this.#try(() => ownBlock.reopen());
    this.#picked.onchange = () => this.#try(async () => {
      const taken = await ownBlock.takeFiles(this.#picked.files ?? [], this.#separate);
      this.#picked.value = '';
      if (!taken) throw new Error('There is no block.json in that folder');
      this.#show('detail');
    });
    this.#agent.onclick = () => this.#try(() => this.#copy());
    this.#online.onclick = () => {
      text(this.#onlineSaid, '');
      this.#keepOnline().catch((error: unknown) => text(this.#onlineSaid, error instanceof Error ? error.message : String(error)));
    };
    get('own-tab').hidden = false;
    this.#unsubscribe = ownBlock.on('changed', () => this.#render());
    this.#render();
  }

  #show(page: 'library' | 'detail' | 'prompt'): void {
    get('own-library').hidden = page !== 'library';
    get('own-detail').hidden = page !== 'detail';
    get('own-prompt').hidden = page !== 'prompt';
    get('own').scrollTop = 0;
    text(this.#said, '');
    this.#render();
  }

  #prompt(title: string, explanation: string, action: string, run: () => Promise<void>, name?: string, forget = false): void {
    const input = get('own-name') as HTMLInputElement;
    const confirm = get('own-confirm') as HTMLButtonElement;
    const cancel = get('own-cancel');
    const back = get('own-detail').hidden ? 'library' : 'detail';
    text(get('own-question'), title);
    text(get('own-explain'), explanation);
    text(confirm, action);
    get('own-edit').hidden = name === undefined;
    get('own-backup').hidden = !forget || this.world.ownBlock.status().folder?.open === 'open';
    confirm.classList.toggle('danger', forget);
    input.value = name ?? '';
    input.oninput = () => { confirm.disabled = !input.value.trim(); };
    input.onkeydown = (event) => {
      if (event.key === 'Enter' && !event.isComposing) confirm.click();
    };
    confirm.disabled = false;
    cancel.onclick = () => this.#show(back);
    confirm.onclick = () => this.#try(async () => {
      confirm.disabled = true;
      try {
        await run();
      } finally {
        confirm.disabled = false;
      }
    });
    this.#show('prompt');
    if (name !== undefined) {
      input.focus();
      input.select();
    } else cancel.focus();
  }

  #manager(): void {
    const { ownBlock } = this.world;
    const name = () => (get('own-name') as HTMLInputElement).value;
    get('own-back').onclick = () => this.#show('library');
    get('own-new').onclick = () => this.#prompt('New block', this.#leaving() + 'Start with an empty room. You can pick its place and connect a folder next.', 'Create block', async () => {
      await ownBlock.create(name());
      this.#show('detail');
    }, 'Block ' + (ownBlock.blocks.length + 1));
    get('own-rename').onclick = () => this.#prompt('Rename block', 'This changes the name in this browser. Your folder keeps its name.', 'Save name', async () => {
      await ownBlock.rename(name());
      this.#show('detail');
    }, ownBlock.selected!.name);
    get('own-import').onclick = () => {
      const open = async () => {
        if (ownBlock.opensFolders) {
          if (await ownBlock.openFolder(true)) this.#show('detail');
        } else {
          this.#separate = true;
          this.#picked.click();
        }
      };
      const leaving = this.#leaving();
      if (leaving) this.#prompt('Open existing folder', leaving + 'Choose a folder with a block.json file to add it to My blocks.', 'Choose folder', open);
      else this.#try(open);
    };
    get('own-forget').onclick = () => {
      const { folder } = ownBlock.status();
      const files = folder ? 'The files in “' + folder.label + '” will stay on disk.' : 'This may be the only copy. Download the files first if you want to keep them.';
      this.#prompt('Forget “' + ownBlock.selected!.name + '”?', this.#leaving() + 'This removes the saved files, location and program data from this browser. ' + files, 'Forget block', async () => {
        await ownBlock.forget();
        this.#show(ownBlock.blocks.length ? 'library' : 'detail');
      }, undefined, true);
    };
    get('own-backup').onclick = () => this.#try(async () => {
      const link = document.createElement('a');
      link.download = ownBlock.selected!.name + '.zip';
      link.href = URL.createObjectURL(await ownBlock.backup());
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    });
  }

  #leaving(): string {
    const { ownBlock } = this.world;
    const { state, visitors, wrong } = ownBlock.status();
    if (state === 'own-host' || state === 'other-computer') return 'Your other host will keep running. ';
    if (!['up', 'starting', 'other-tab'].includes(state) || !ownBlock.selected) return '';
    if (state === 'starting' && wrong.length) return 'This stops checking the folder. ';
    return 'This takes “' + ownBlock.selected!.name + '” down' + (visitors ? ' and ends current visits. ' : '. ');
  }

  #list(status: OwnBlockStatus): void {
    const { ownBlock } = this.world;
    const { blocks, selected } = ownBlock;
    text(get('own-summary'), blocks.length ? 'Saved in this browser. You can host one block at a time.' : 'Create your first block or open a folder with a block.json file.');
    const list = get('own-list');
    const template = get('own-row') as HTMLTemplateElement;
    list.replaceChildren(...blocks.map((block) => {
      const current = selected?.id === block.id;
      const box = current ? selected.box : block.box;
      const row = template.content.firstElementChild!.cloneNode(true) as HTMLButtonElement;
      const badge = row.querySelector('.own-status') as HTMLElement;
      const live = current && status.state === 'up';
      const away = current && ['own-host', 'other-tab', 'other-computer'].includes(status.state);
      const invalid = current ? !!status.wrong.length || status.state === 'failed' : block.invalid;
      text(row.querySelector('bdi')!, block.name);
      text(row.querySelector('small')!, box ? position(box) : block.label || 'No place yet');
      badge.dataset.tone = invalid ? 'warning' : live ? 'live' : '';
      text(badge, invalid ? (live ? 'Live · edit failed' : 'Invalid') : live ? 'Live' : away ? 'Hosted elsewhere' : current && status.state === 'starting' ? 'Starting' : 'Offline');
      row.onclick = () => {
        if (current) return this.#show('detail');
        const select = async () => {
          await ownBlock.select(block.id);
          this.#show('detail');
        };
        const leaving = this.#leaving();
        if (leaving) this.#prompt('Switch to “' + block.name + '”?', leaving + 'You can put either block back up from My blocks.', 'Switch block', select);
        else this.#try(select);
      };
      return row;
    }));
  }

  /** Does what a button is for, and says so if it cannot be done. */
  #try(act: () => Promise<unknown>): void {
    text(this.#said, '');
    act().catch((error: unknown) => text(this.#said, error instanceof Error ? error.message : String(error)));
  }

  /** Copies what the agent is told. It is on the page as well, for whoever the browser does not let copy. */
  async #copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(forAgent(this.world.ownBlock.status()));
      text(this.#said, 'Copied. Paste it to your agent and say what you want');
    } catch {
      this.#message.select();
      text(this.#said, 'Copy the text above and paste it to your agent');
    }
  }

  /** Gives the person a key file for a host of theirs, and what to tell their agent about it. */
  async #keepOnline(): Promise<void> {
    const { ownBlock } = this.world;
    const { text: key, expires } = ownBlock.hostKey();
    const file = 'lobby-host.key';
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([key], { type: 'application/octet-stream' }));
    link.download = file;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    const message = forHost(ownBlock.status(), file, expires);
    this.#onlineMessage.value = message;
    this.#onlineMessage.hidden = false;
    try {
      await navigator.clipboard.writeText(message);
      text(this.#onlineSaid, `${file} is in your downloads, and what to tell your agent is copied. Keep the file to yourself: it is you until ${new Date(expires).toLocaleDateString()}`);
    } catch {
      this.#onlineMessage.select();
      text(this.#onlineSaid, `${file} is in your downloads. Copy the text above for your agent, and keep the file to yourself`);
    }
  }

  #render(): void {
    const { ownBlock } = this.world;
    const status = ownBlock.status();
    const { state, box, size, folder, wrong, inside } = status;
    const { selected } = ownBlock;
    const displayed = selected?.id ?? (ownBlock.blocks.length ? 'library' : 'empty');
    if (this.#displayed !== displayed) {
      this.#displayed = displayed;
      this.#onlineMessage.hidden = true;
      this.#onlineMessage.value = '';
      text(this.#onlineSaid, '');
      text(this.#said, '');
      get('own-prompt').hidden = true;
      get('own-library').hidden = !!selected || !ownBlock.blocks.length;
      get('own-detail').hidden = !get('own-library').hidden;
    }
    if (!get('own-library').hidden) this.#list(status);
    const invalid = wrong.length > 0 && !status.serving;
    text(get('own-storage'), status.storageError ?? '');
    get('own-rename').hidden = get('own-forget').hidden = !selected;
    text(get('own-title'), selected?.name ?? (state === 'none' ? 'A place of your own' : ''));
    this.#state.hidden = state === 'none';
    this.#state.dataset.tone = wrong.length || state === 'failed' || inside ? 'warning' : state === 'up' ? 'live' : '';
    text(this.#state, invalid ? 'Invalid block' : {
      none: 'A place of your own', down: 'Your block is down', starting: 'Putting it up…', up: 'Your block is up',
      'other-tab': 'Hosted in another tab', 'other-computer': 'Hosted on another computer', 'own-host': 'Kept online by your host', failed: 'It could not be put up',
    }[state]);
    text(this.#note, invalid ? (state === 'starting' && folder?.open === 'open' ? 'Nothing is live. Fix the files in your folder and this page will try again.' : 'Nothing is live. Check the folder or forget this block to start fresh.') : this.#about(status));

    const here = state === 'up' || state === 'starting' || state === 'failed';
    const elsewhere = state === 'other-tab' || state === 'other-computer';
    this.#place.hidden = elsewhere || state === 'starting' || state === 'own-host';
    (this.#place as HTMLButtonElement).disabled = wrong.length > 0 || (!!selected && !size);
    text(this.#place, box ? 'Move it' : selected ? 'Place it' : 'Pick a place');
    this.#up.hidden = !box || !(state === 'down' || state === 'failed');
    // A host of the person's own takes it from the page that hosts it, or from none. A folder is where it takes the files from.
    this.#onlinePart.hidden = !size || invalid || !box || !folder || !(state === 'up' || state === 'down' || state === 'own-host');
    text(this.#online, state === 'own-host' ? 'A new key for your host' : 'Keep it online');
    text(this.#onlineNote, state === 'own-host'
      ? 'A computer of yours serves your block, also while this page is closed. Its key lasts 90 days from the day you made it: before then, make a new one here and have your agent put it in place.'
      : 'A Linux, macOS or Windows computer can keep your block online while it stays awake. Visitors connect directly and can see its IP address. A VPS keeps your home IP private, and visitors on VPNs can enter there too. You’ll get a private key file and instructions for your agent.');
    this.#down.hidden = !here && !elsewhere;
    text(this.#down, invalid && state === 'starting' ? 'Stop checking' : elsewhere ? 'Do not wait for it' : 'Take it down');
    // What is to be done next is the one that stands out.
    this.#place.classList.toggle('primary', !box && !invalid);
    this.#up.classList.toggle('primary', !this.#up.hidden);

    const watches = ownBlock.opensFolders;
    text(this.#files, state === 'own-host' ? `Your host serves its own copy of the files. After a change in “${folder?.label ?? 'the folder'}”, your agent copies it there.`
      : !folder ? (watches
      ? 'Your agent builds it in a folder on this computer. Pick an empty one, and you get a message to paste to your agent.'
      : 'Its files are kept in this browser. To build on it with your agent, open this page in Chrome or Edge on a computer.')
      : folder.open === 'open' ? (state === 'down' ? `Folder “${folder.label}” is connected.` : `This page checks “${folder.label}” for changes while it’s open.`)
      : folder.open === 'asks' ? `The browser asks before this page may read “${folder.label}” again. The last files are served until then.`
      : `Its files are a copy of “${folder.label}”. Pick the folder again after a change.`);
    const retry = folder?.open === 'open' && invalid && state === 'down';
    this.#again.hidden = folder?.open !== 'asks' && !retry;
    text(this.#again, retry ? 'Check folder again' : folder ? `Open “${folder.label}” again` : '');
    this.#agent.hidden = this.#message.hidden = invalid || folder?.open !== 'open' || !size || state === 'own-host';
    if (!this.#agent.hidden) {
      const message = forAgent(status);
      if (this.#message.value !== message) this.#message.value = message;
    }
    text(this.#folder, folder ? 'Another folder' : watches ? 'Build it with your agent' : 'Take its files from a folder');
    // Once the block stands, this is what comes next.
    this.#folder.classList.toggle('primary', watches && !folder && state === 'up');
    const lines = wrong.length ? [...(status.serving ? ['The last working version is still live.'] : []), ...wrong] : inside ? ['Nobody can get in:', inside] : [];
    this.#wrong.hidden = lines.length === 0;
    text(this.#wrong, lines.join('\n'));
    const exterior = get('own-exterior');
    exterior.hidden = !status.exterior || wrong.length > 0;
    text(exterior, status.exterior?.text ?? '');
  }

  #about({ state, box, size, visitors, said }: OwnBlockStatus): string {
    const where = box ? position(box) : '';
    const large = size ? `${size[0]} × ${size[1]} m, ${size[2]} m high` : '';
    switch (state) {
      case 'none': return 'Walk to where it should stand, then draw it on the ground. It is there for everybody while this page is open.';
      case 'down': return box ? `It stood at ${where}. Somebody else may take the ground while it is down.` : `It is ${large}, and has no place yet.`;
      case 'starting': return where;
      case 'up': return `${[where, large].filter(Boolean).join(', ')}. ${visitors === 0 ? 'Nobody else is visiting' : visitors === 1 ? '1 person is visiting' : `${visitors} people are visiting`}. Keep this page open.`;
      case 'other-tab': return 'This tab takes it over when the other one closes.';
      case 'other-computer': return 'This page takes it over when the other one stops.';
      case 'own-host': return `It stands at ${where}, served by a host of yours: it is up while that runs, also with this page closed.`;
      case 'failed': return said ?? '';
    }
  }

  destroy(): void {
    this.#unsubscribe();
  }
}

import type { World } from '../World';
import type { OwnBlockStatus } from '../systems/ClientOwnBlock';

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
    'Read AGENTS.md there first. It says how a block is made and what you may do. There is nothing to install or to start: my browser serves the folder, and what you save is up a second or two later. After each save, read block-status.txt to see whether it was taken.',
    '',
    `The block is ${size![0]} m wide (x), ${size![1]} m deep (z) and ${size![2]} m high${box ? `, and stands around x ${box[0] + box[2] / 2}, z ${box[1] + box[3] / 2}` : ''}.`,
    '',
    'If I have not said below what I want, ask me. Then build a first version, have me look, and go on from there.',
    '',
    'What I want: ',
  ].join('\n');
}

/**
 * What the person hands to their agent to keep the block up on a Linux computer or server of theirs, with the key file
 * `ClientOwnBlock.hostKey` made, which is in their downloads as `file`.
 */
export function forHost({ box, size, folder }: OwnBlockStatus, file: string, expires: number): string {
  const [x, z] = box ? [box[0], box[1]] : [0, 0];
  return [
    `Keep my block in Lobby (${location.origin}) online when my browser is closed, hosted by mv-host on a Linux computer that stays on: this one if it runs Linux and I say so, or else a small rented Linux server, which you walk me through renting.`,
    '',
    `Follow "Host it with mv-host" in docs/build.md of the Lobby repository there: "Get ready", then "Keep it running", with "On a rented server" if it is one, and "The key". In place of the key the host would make, it uses mine: "${file}" in my downloads, which my browser made. Copy it to ~/.config/metaverse/host.key on that computer (mode 600, in a folder at 700), and to nowhere else: it acts as me until ${new Date(expires).toISOString().slice(0, 10)}. Never print or paste it, and delete the copy in my downloads once it is in place. \`node apps/host/bin/mv-host.mjs key\` says whom it acts for.`,
    '',
    `The block's files are in a folder named "${folder?.label ?? 'my block'}" on my computer: copy them into blocks/mine there. It is ${size![0]} m wide (x), ${size![1]} m deep (z) and ${size![2]} m high, with its corner at x ${x}, z ${z}, so start it with --corner ${x},${z}.`,
    '',
    'While my browser still hosts it, the host waits ("identity-hosting" in its status). Then tell me to press "Take it down" on the Block page, and it takes the block over within half a minute, at the same place.',
  ].join('\n');
}

/** The tablet's page about the person's own block: how it stands, where it goes and what is in it. What it does is ClientOwnBlock's. */
export class OwnBlockPanel {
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
    this.#place.onclick = () => {
      close();
      const { size } = ownBlock.status();
      placing.begin({ ...(size ? { size } : {}), ...(ownBlock.key ? { moves: ownBlock.key } : {}), done: (box, side) => void ownBlock.place(box, side) });
      // The mouse points from now on, without another click.
      if (!document.body.classList.contains('touch')) {
        (world.graphics.renderer.domElement.requestPointerLock() as Promise<void> | undefined)?.catch(() => {});
      }
    };
    this.#up.onclick = () => void ownBlock.putUp();
    this.#down.onclick = () => void ownBlock.takeDown();
    this.#folder.onclick = () => (ownBlock.opensFolders ? this.#try(async () => (await ownBlock.openFolder()) && this.#copy()) : this.#picked.click());
    this.#again.onclick = () => this.#try(() => ownBlock.reopen());
    this.#picked.onchange = () => this.#try(async () => {
      const taken = await ownBlock.takeFiles(this.#picked.files ?? []);
      this.#picked.value = '';
      if (!taken) throw new Error('There is no block.json in that folder');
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
    text(this.#state, {
      none: 'A place of your own', down: 'Your block is down', starting: 'Putting it up…', up: 'Your block is up',
      'other-tab': 'Hosted in another tab', 'other-computer': 'Hosted on another computer', 'own-host': 'Kept online by your host', failed: 'It could not be put up',
    }[state]);
    text(this.#note, this.#about(status));

    const here = state === 'up' || state === 'starting' || state === 'failed';
    const elsewhere = state === 'other-tab' || state === 'other-computer';
    this.#place.hidden = elsewhere || state === 'starting' || state === 'own-host';
    text(this.#place, box ? 'Move it' : size ? 'Place it' : 'Pick a place');
    this.#up.hidden = !box || !(state === 'down' || state === 'failed');
    // A host of the person's own takes it from the page that hosts it, or from none. A folder is where it takes the files from.
    this.#onlinePart.hidden = !box || !folder || !(state === 'up' || state === 'down' || state === 'own-host');
    text(this.#online, state === 'own-host' ? 'A new key for your host' : 'Keep it online');
    text(this.#onlineNote, state === 'own-host'
      ? 'A computer of yours serves your block, also while this page is closed. Its key lasts 90 days from the day you made it: before then, make a new one here and have your agent put it in place.'
      : 'Your block is up only while this page is open. A computer of yours that stays on can serve it instead: a Linux computer, or a small rented server for about $5 a month, which also keeps your IP address from visitors. You get a key file and a message for your agent, who sets it up. Then you take it down here, and that computer takes over.');
    this.#down.hidden = !here && !elsewhere;
    text(this.#down, elsewhere ? 'Do not wait for it' : 'Take it down');
    // What is to be done next is the one that stands out.
    this.#place.classList.toggle('primary', !box);
    this.#up.classList.toggle('primary', !this.#up.hidden);

    const watches = ownBlock.opensFolders;
    text(this.#files, state === 'own-host' ? `Your host serves its own copy of the files. After a change in “${folder?.label ?? 'the folder'}”, your agent copies it there.`
      : !folder ? (watches
      ? 'Your agent builds it in a folder on this computer. Pick an empty one, and you get a message to paste to your agent.'
      : 'Its files are kept in this browser. To build on it with your agent, open this page in Chrome or Edge on a computer.')
      : folder.open === 'open' ? `It is built from the folder “${folder.label}”. What is saved there is up in a moment.`
      : folder.open === 'asks' ? `The browser asks before this page may read “${folder.label}” again. The last files are served until then.`
      : `Its files are a copy of “${folder.label}”. Pick the folder again after a change.`);
    this.#again.hidden = folder?.open !== 'asks';
    text(this.#again, folder ? `Open “${folder.label}” again` : '');
    this.#agent.hidden = this.#message.hidden = folder?.open !== 'open' || !size || state === 'own-host';
    if (!this.#agent.hidden) {
      const message = forAgent(status);
      if (this.#message.value !== message) this.#message.value = message;
    }
    text(this.#folder, folder ? 'Another folder' : watches ? 'Build it with your agent' : 'Take its files from a folder');
    // Once the block stands, this is what comes next.
    this.#folder.classList.toggle('primary', watches && !folder && state === 'up');
    const lines = wrong.length ? ['What was saved last is not up:', ...wrong] : inside ? ['Nobody can get in:', inside] : [];
    this.#wrong.hidden = lines.length === 0;
    text(this.#wrong, lines.join('\n'));
  }

  #about({ state, box, size, visitors, said }: OwnBlockStatus): string {
    const where = box ? `X ${box[0] + box[2] / 2} · Z ${box[1] + box[3] / 2}` : '';
    const large = size ? `${size[0]} × ${size[1]} m, ${size[2]} m high` : '';
    switch (state) {
      case 'none': return 'Walk to where it should stand, then draw it on the ground. It is there for everybody while this page is open.';
      case 'down': return box ? `It stood at ${where}. Somebody else may take the ground while it is down.` : `It is ${large}, and has no place yet.`;
      case 'starting': return where;
      case 'up': return `${where}, ${large}. ${visitors === 0 ? 'Nobody else is visiting' : visitors === 1 ? '1 person is visiting' : `${visitors} people are visiting`}. Keep this page open.`;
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

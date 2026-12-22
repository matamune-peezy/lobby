import type { World } from '../World';
import { DATA_FILE } from '../systems/ClientOwnBlock';
import type { OwnBlockStatus } from '../systems/ClientOwnBlock';
import type { BlockEntry } from '../extras/stores/OwnBlockStore';

type Box = NonNullable<OwnBlockStatus['box']>;

const position = (box: Box) => `X ${box[0] + box[2] / 2} · Z ${box[1] + box[3] / 2}`;

const get = (id: string) => document.getElementById(id)!;

function text(node: Element, value: string): void {
  if (node.textContent !== value) node.textContent = value;
}

/** What the key file is called. */
const KEY_FILE = 'lobby-host.key';

/** What `forHost` is about: a new block at the place that was picked, a block whose files this browser still has, or a host that runs. */
export type ForHost = { is: 'new'; box: Box; side: string } | { is: 'saved'; block: BlockEntry } | { is: 'renewal' };

/** What the person hands to their agent with the key file, which knows nothing yet. */
export function forHost(what: ForHost, expires: number): string {
  const skill = `${location.origin}/agent/SKILL.md`;
  const key = `Use the new "${KEY_FILE}" from my downloads. It acts as me until ${new Date(expires).toISOString().slice(0, 10)}. Follow “The key” in docs/build.md for the host account’s path and permissions. Never print, paste or commit the key. Verify the installed key before removing the downloaded copy.`;
  if (what.is === 'renewal') {
    return [
      `Read ${skill} and renew the key for my existing Lobby host. Keep the same folder, size, location and startup settings.`,
      key,
      'Check that both keys belong to the same identity before replacing the old key. Restart the existing host and verify the block is live in the same place.',
    ].join('\n\n');
  }
  const where = 'If I haven’t said where to run it, ask me first. I can use a Linux, macOS or Windows computer or a VPS.';
  if (what.is === 'saved') {
    const { name, label, box } = what.block;
    return [
      `Read ${skill} and put my existing Lobby block online. My browser used to host it. ${where}`,
      key,
      [
        `Its files are in "${name}.zip" in my downloads.${label ? ` It was served from a folder named "${label}" on this computer. If you find that one, compare the two and use the newer files.` : ''}`,
        'Install the key before the first start. Put the files into a new folder under blocks/ on the host and keep the size in block.json.',
        box ? `Start it with --corner ${box[0]},${box[1]} every time.` : 'It has no place yet, so ask me where it should stand.',
        `If the zip has a ${DATA_FILE}, follow “Data from a browser” in docs/build.md.`,
      ].join(' '),
      'Check the location and send me the visit link.',
    ].join('\n\n');
  }
  const [x, z, width, depth, height] = what.box;
  return [
    `Read ${skill}, then build my block in Lobby and keep it online. Lobby is a shared 3D world where people walk around and visit each other’s places. ${where}`,
    key,
    `Install the key before the first start. Begin with a copy of the starter in a new folder under blocks/. It is ${width} m wide (x), ${depth} m deep (z) and ${height} m high, so its block.json has "size": [${width}, ${height}, ${depth}]. People come from its ${what.side} side, so set FRONT in main.js to '${what.side}'. Start it with --corner ${x},${z} every time.`,
    'Check the location and send me the visit link. If I have not said below what I want, ask me. Then build a first version, have me look, and go on from there.',
    'What I want: ',
  ].join('\n\n');
}

/** Has the browser save a file. */
function download(file: Blob, name: string): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** The tablet's page about the person's own block: where it goes, and the key and the message their agent hosts it with. What it does is ClientOwnBlock's. */
export class OwnBlockPanel {
  readonly #state = get('own-state');
  readonly #place = get('own-place');
  readonly #online = get('own-online');
  readonly #message = get('own-message') as HTMLTextAreaElement;
  readonly #said = get('own-said');
  readonly #unsubscribe: () => void;

  /** `close` puts the tablet away. */
  constructor(readonly world: World, close: () => void) {
    const { ownBlock, placing } = world;
    this.#place.onclick = () => {
      close();
      const { state, box } = ownBlock.status();
      placing.begin({
        ...(box && state === 'picked' ? { size: [box[2], box[3], box[4]] as const } : {}),
        done: (box, side) => {
          this.#message.hidden = true;
          text(this.#said, '');
          ownBlock.place(box, side);
        },
      });
      // The mouse points from now on, without another click.
      if (!document.body.classList.contains('touch')) {
        (world.graphics.renderer.domElement.requestPointerLock() as Promise<void> | undefined)?.catch(() => {});
      }
    };
    this.#online.onclick = () => this.#try(() => {
      const { state, box, side } = ownBlock.status();
      return this.#hand(state === 'picked' ? { is: 'new', box: box!, side: side! } : { is: 'renewal' });
    });
    get('own-tab').hidden = false;
    this.#unsubscribe = ownBlock.on('changed', () => this.#render());
    this.#render();
  }

  /** Does what a button is for, and says so if it cannot be done. */
  #try(act: () => Promise<unknown>): void {
    text(this.#said, '');
    void (async () => act())().catch((error: unknown) => text(this.#said, error instanceof Error ? error.message : String(error)));
  }

  /** Gives the person a key file for a host of theirs, and what to tell their agent. It is on the page as well, for whoever the browser does not let copy. */
  async #hand(what: ForHost): Promise<void> {
    const { text: key, expires } = this.world.ownBlock.hostKey();
    download(new Blob([key], { type: 'application/octet-stream' }), KEY_FILE);
    const message = forHost(what, expires);
    this.#message.value = message;
    this.#message.hidden = false;
    try {
      await navigator.clipboard.writeText(message);
      text(this.#said, `${KEY_FILE} is in your downloads, and what to tell your agent is copied. Keep the file to yourself: it is you until ${new Date(expires).toLocaleDateString()}`);
    } catch {
      this.#message.select();
      text(this.#said, `${KEY_FILE} is in your downloads. Copy the text above for your agent, and keep the file to yourself`);
    }
    this.#said.scrollIntoView({ block: 'nearest' });
  }

  #render(): void {
    const { ownBlock } = this.world;
    const { state, box } = ownBlock.status();
    const where = box ? `${position(box)}, ${box[2]} × ${box[3]} m, ${box[4]} m high` : '';
    const served = state === 'stands' || state === 'stood';
    text(get('own-title'), state === 'none' ? 'A place of your own' : 'Your block');
    this.#state.hidden = state === 'none';
    this.#state.dataset.tone = state === 'stands' ? 'live' : '';
    text(this.#state, state === 'stands' ? 'Online' : state === 'stood' ? 'Not in sight' : 'Not online yet');
    text(get('own-note'), {
      none: 'Walk to where it should stand, then draw it on the ground. You get a message for your agent, who builds the block and keeps it online from a computer or server of yours.',
      picked: `${where}. Nothing stands there until your host runs, and somebody else may take the ground.`,
      stands: `${where}. Your host serves it. Ask your agent to change or move it.`,
      stood: `${where}, when you were last near it. It is there as long as your host runs.`,
    }[state]);
    this.#place.hidden = state === 'stands';
    text(this.#place, state === 'none' ? 'Pick a place' : 'Pick another place');
    this.#place.classList.toggle('primary', state === 'none');

    get('own-online-part').hidden = state === 'none';
    text(get('own-online-title'), served ? 'Your host’s key' : 'Put it online');
    text(get('own-online-note'), served
      ? 'Your host acts for you with a key that lasts 90 days from the day you made it. Before then, make a new one here and have your agent put it in place.'
      : 'A Linux, macOS or Windows computer can keep your block online while it stays awake. Visitors connect directly and can see its IP address. A VPS keeps your home IP private, and visitors on VPNs can enter there too. You’ll get a private key file and a message for your agent.');
    text(this.#online, served ? 'A new key for your host' : 'Get the key and the message');
    this.#online.classList.toggle('primary', state === 'picked');
    this.#list(ownBlock.saved);
  }

  /** The blocks this browser still has the files of. */
  #list(blocks: readonly BlockEntry[]): void {
    const { ownBlock } = this.world;
    get('own-saved').hidden = blocks.length === 0;
    const template = get('own-row') as HTMLTemplateElement;
    get('own-list').replaceChildren(...blocks.map((block) => {
      const row = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
      const button = (name: string) => row.querySelector(`[name=${name}]`) as HTMLButtonElement;
      const [forget, sure] = [button('forget'), row.querySelector('.own-sure') as HTMLElement];
      text(row.querySelector('bdi')!, block.name);
      text(row.querySelector('small')!, block.box ? `Stood at ${position(block.box)}` : 'Never placed');
      button('files').onclick = () => this.#try(async () => download(await ownBlock.backup(block.id), `${block.name}.zip`));
      button('online').onclick = () => this.#try(() => this.#hand({ is: 'saved', block }));
      forget.onclick = () => { sure.hidden = false; };
      button('keep').onclick = () => { sure.hidden = true; };
      button('sure').onclick = () => this.#try(() => ownBlock.forget(block.id));
      return row;
    }));
  }

  destroy(): void {
    this.#unsubscribe();
  }
}

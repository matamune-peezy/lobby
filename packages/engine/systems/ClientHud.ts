// The visitor's tablet, status and optional detailed diagnostics panel.
//
// The panel is a list of named lines. Any system sets one with `say`, and this one sets the lines about
// the world as a whole itself, twice a second: how fast it is drawn, where the person is, how the
// network stands, what is known of the blocks nearby and of what is in them, and how the program of the
// block the person stands in gets on with its host. The tablet summarizes the connection and place.

import { Guide, type BlockAction } from '../ui/Guide';
import { PlacingBar } from '../ui/PlacingBar';
import { Tablet, read, save } from '../ui/Tablet';
import { System } from './System';
import { ControlPriorities } from '../extras/world/ControlPriorities';
import { DISTRICT_SIZE } from '../extras/world/grid';
import { areaOf } from '../extras/block/BlockPlace';
import type { BlockInfo } from '../entities/Block';
import type { VisitStatus } from './Network';

/** How many bytes of how many, both in the unit that suits the larger. */
function sizes(bytes: number, total: number): string {
  if (total < 1024) return `${bytes} of ${total} B`;
  const [unit, name] = total < 1024 * 1024 ? [1024, 'KiB'] : [1024 * 1024, 'MiB'];
  return `${(bytes / unit).toFixed(1)} of ${(total / unit).toFixed(1)} ${name}`;
}

/** How wide the column of names is, in characters. */
const NAMES = 9;

/** How long the panel's lines about the world stand before they are set again, in seconds. */
const REFRESH_SECONDS = 0.5;

/** How long the first visit's line about the person's address is in view, in seconds. */
const NOTE_SECONDS = 9;

/** What the panel says of a block whose nodes refused this client's visit, by the reason. */
const REFUSED: Partial<Record<VisitStatus, string>> = {
  full: 'is full',
  'too-many': 'is one too many',
  'no-block': 'is not there',
  incompatible: 'is of another version than this page',
};

/**
 * The panel and the strip as a system. `say` sets a line of the panel at any time, and in every tick's
 * `postTick`, when the tick has been drawn, this counts it and twice a second sets the lines about the
 * world. The page says why a nearby block is closed in its own words. A program cannot write there.
 */
export class ClientHud extends System {
  #guide!: Guide;
  #tablet!: Tablet;
  #placing?: PlacingBar;
  #painted = false;

  /** The first visit's line about who can learn the person's address, until it was in view for long enough, and for how many seconds it was. */
  #note: HTMLElement | undefined;
  #noted = 0;

  /** The program adapter supplies only the closest in-range action of the current visit. */
  action(action?: BlockAction): void {
    this.#guide.action(action);
  }

  /** Attach the page's master output. Passing no callback disconnects it. */
  volume(set?: (level: number) => void): void {
    this.#tablet.audio(set);
  }

  readonly #element = document.getElementById('hud')!;
  readonly #diagnostics = document.getElementById('stats')!;
  readonly #notice = document.getElementById('notice')!;
  readonly #status = document.getElementById('status')!;
  readonly #population = document.getElementById('population')!;
  readonly #cell = document.getElementById('cell')!;
  readonly #coords = document.getElementById('coords')!;

  /** The panel's lines by name, in the order they were first set. */
  readonly #lines = new Map<string, string>();

  /** The ticks and the seconds since the lines about the world were last set. */
  #frames = 0;
  #since = 0;

  /**
   * Says that the node and the renderer are starting, and listens for how that goes. It is the first
   * system to be initialised and listens here, not in `start`, so that it hears the renderer fail to
   * start, after which nothing is started.
   */
  init(): void {
    this.#guide = new Guide(this.world);
    this.#tablet = new Tablet(this.world, () => this.#guide.replay());
    const toggle = () => {
      this.#tablet.close();
      this.#element.hidden = !this.#element.hidden;
      this.#diagnostics.setAttribute('aria-expanded', String(!this.#element.hidden));
    };
    this.#diagnostics.addEventListener('click', toggle);
    this.world.controls.bind({
      priority: ControlPriorities.PLAYER,
      onKeyDown: (code, held) => {
        if (code === 'KeyE' && this.#guide.activate(held)) return true;
        if (code === 'KeyI' && !held) toggle();
        return false;
      },
    });

    this.say('node', 'starting');
    this.say('gpu', 'starting');
    const { graphics, stage, network, interiors } = this.world;
    const failed = (error: unknown): void => {
      this.say('gpu', `failed to start: ${error}`);
      window.dispatchEvent(new Event('lobby-failed'));
    };
    graphics.on('ready', (backend) => this.say('gpu', backend));
    graphics.on('failed', failed);
    graphics.on('lost', (message) => this.say('gpu', `lost: ${message}`));
    // A page made of fewer systems (the programs test page) has no recovery to listen to, and no placing.
    if (this.world.recovery) this.world.recovery.on('said', (text) => (this.#notice.textContent = text));
    stage.on('failed', failed);
    network.on('ready', (identity, key) => this.say('me', `${identity.slice(0, 8)} / ${key.slice(0, 8)}`));
    network.on('failed', (error) => this.say('node', `failed to start: ${error}`));
    interiors.on('said', (text) => this.say('interior', text));
    interiors.on('closed', (why) => (this.#notice.textContent = why));
    interiors.on('steered', (on) => this.#steered(on));
  }

  start(): void {
    this.#tablet.start();
    if (this.world.placing) this.#placing = new PlacingBar(this.world);
  }

  /** Hide the page's movement hints while the program handles movement. The tablet stays available. */
  #steered(on: boolean): void {
    if (on) this.#guide.action();
    document.body.classList.toggle('steered', on);
  }

  /**
   * Sets one named line of the panel. Lines keep the order they were first set in. A text of several lines
   * is set under its name with every line after the first indented to line up with the first.
   */
  say(name: string, text: string): void {
    if (this.#lines.get(name) === text) return;
    this.#lines.set(name, text);
    this.#summarize(name, text);
    const indent = `\n${' '.repeat(NAMES)}`;
    this.#element.textContent = [...this.#lines]
      .map(([key, value]) => `${key.padEnd(NAMES)}${value.replaceAll('\n', indent)}`)
      .join('\n');
  }

  /**
   * Counts the tick, and twice a second sets the lines about the world: how many ticks a second there
   * were, where the rig stands and in which district, and, once the network is ready, how it stands with
   * the node, its links and its peers, with the blocks nearby, with what is in them and with the host
   * half of the block the person stands in. For the line
   * about blocks it has the blocks take where every visit stands from the network first, since a visit
   * comes to be asked for, and to wait, without the network saying so.
   */
  postUpdate(): void {
    if (this.#tablet.dialog.open) this.#tablet.held.aim();
  }

  destroy(): void {
    this.#tablet.destroy();
    this.#placing?.destroy();
  }

  postTick(): void {
    // Guide and privacy timers start only once the overlay yields.
    if (!this.#painted && !document.body.classList.contains('loading')) {
      this.#painted = true;
      if (read('notice') !== 'seen') {
        this.#note = document.getElementById('privacy')!;
        this.#note.hidden = false;
      }
    }
    if (this.#painted) {
      this.#tablet.draw();
      if (!this.#tablet.dialog.open) this.#guide.update();
    }
    this.#frames += 1;
    this.#since += this.world.delta;
    if (this.#since < REFRESH_SECONDS) return;
    // The style sheet takes the note away while the tablet is open or a block steers.
    if (this.#note?.getClientRects().length && (this.#noted += this.#since) > NOTE_SECONDS) {
      this.#note.hidden = true;
      this.#note = undefined;
      save('notice', 'seen');
    }
    const { entities, graphics, network } = this.world;
    const { x, z } = graphics.rig.position;
    this.say('fps', (this.#frames / this.#since).toFixed(0));
    this.say('position', `${x.toFixed(1)}, ${z.toFixed(1)}`);
    const [districtX, districtZ] = [Math.floor(x / DISTRICT_SIZE), Math.floor(z / DISTRICT_SIZE)];
    // The area the district is in, if the world hands it to one, by the name the world's file gives it.
    const area = areaOf(districtX, districtZ, network.areas());
    this.say('cell', `${districtX}, ${districtZ}${area ? ` · ${area.name}` : ''}`);
    if (network.identity !== undefined) {
      const stats = network.stats();
      this.say('node', stats.node);
      this.say('links', `${stats.links} open${stats.opening ? `, ${stats.opening} opening` : ''}`);
      this.say('peers', `${entities.people.size} joined`);
      this.say('poses/s', (entities.takePoseCount() / this.#since).toFixed(0));
      entities.visitsChanged(network.visits());
      this.say('blocks', this.#blocksLine());
      this.say('content', this.#contentLine());
      this.say('program', this.#programLine());
    }
    this.#frames = 0;
    this.#since = 0;
  }

  /**
   * The panel's line about blocks: how many are near, and how this client stands with them. Each block is
   * named once, also the one the avatar is inside. A visit that is asked for or waits to be is not named:
   * the answer follows in a moment, or the state machine asks again in a few seconds.
   */
  #blocksLine(): string {
    const { entities, graphics } = this.world;
    const whose = (block: BlockInfo) => `${block.owner.slice(0, 8)}'s`;
    const refused = (block: BlockInfo) => block.visit && REFUSED[block.visit];
    const parts = [`${entities.blocks.size} near`];
    const inside = entities.blockAt(graphics.rig.position);
    if (inside) {
      const why = refused(inside);
      const how = inside.visit === 'visiting' ? ', visiting' : why ? `, which ${why}` : '';
      parts.push(`inside ${whose(inside)}${how}`);
    }
    const others = [...entities.blocks.values()].filter((block) => block !== inside);
    const visiting = others.filter((block) => block.visit === 'visiting');
    if (visiting.length) parts.push(`visiting ${visiting.map(whose).join(', ')}`);
    for (const block of others) {
      const why = refused(block);
      if (why) parts.push(`${whose(block)} ${why}`);
    }
    return parts.join(' · ');
  }

  /**
   * The panel's text about what is in the visited blocks: a line for each block whose scene is known or
   * refused, or `none`. A line says whose block it is, how many of its program's files and bytes have
   * arrived, and what came of its outside, as ./ClientPrograms words it:
   *
   *     bc945f51's 5 of 5 files, 31.1 of 31.1 KiB, outside 24928 vertices
   *
   * and in place of the last part `no outside`, `outside refused`, `outside failed` or `safe mode`, among
   * others, or nothing while there is nothing to say yet. A scene that is refused has only the reason,
   * which is the state machine's own sentence. Nothing here is a host's text or its program's.
   */
  #contentLine(): string {
    const { content, programs } = this.world;
    const lines = content.list().map((known) => {
      const whose = `${(known.owner ?? known.host).slice(0, 8)}'s`;
      if (known.refused !== undefined) return `${whose} refused: ${known.refused}`;
      const { bytes, bytesTotal } = known.progress;
      const stalled = known.stalled ? ', stalled' : '';
      const note = programs.note(known.host);
      return `${whose} ${known.files} of ${known.filesTotal} files, ${sizes(bytes, bytesTotal)}${stalled}${note ? `, ${note}` : ''}`;
    });
    return lines.length ? lines.join('\n') : 'none';
  }

  /**
   * The panel's line about the program of the block the person stands in, as ./ClientPrograms words it:
   * whether the block's host half answers the copy that runs here, its epoch, and how many messages
   * went up to it and came down from it:
   *
   *     bc945f51's host half answers, epoch 2, 14 up, 31 down
   *
   * or `none` while the person stands in no block or no copy of that block's program runs here.
   * Nothing here is a host's text or its program's.
   */
  #programLine(): string {
    const { entities, graphics, programs } = this.world;
    const inside = entities.blockAt(graphics.rig.position);
    return (inside && programs.channelNote(inside.host)) || 'none';
  }

  /** Keeps connection failures visible with the panel folded away. */
  #summarize(name: string, text: string): void {
    if (name === 'cell') this.#cell.textContent = 'District ' + text;
    if (name === 'position') this.#coords.textContent = 'X ' + text.replace(', ', ' · Z ');
    if (name === 'node' || name === 'peers') {
      const node = this.#lines.get('node') ?? '';
      const online = node === 'signed in';
      const offline = /lost|failed|not found|disconnected/.test(node);
      this.#status.classList.toggle('online', online);
      this.#population.textContent = online ? 'Connected' : offline ? 'Offline' : 'Connecting';
      document.getElementById('offline')!.hidden = !offline;
      this.#population.title = node;
    }
    if (name === 'gpu' && text.startsWith('failed')) this.#notice.textContent = text;
  }
}

declare module '../World' {
  interface Systems {
    hud: ClientHud;
  }
}

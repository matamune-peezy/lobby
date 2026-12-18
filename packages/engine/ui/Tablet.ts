import type { World } from '../World';
import { OwnBlockPanel } from './OwnBlockPanel';
import { VoicePanel } from './VoicePanel';
import { PeoplePanel } from './PeoplePanel';
import { ChatBox } from './ChatBox';
import { HeldTablet } from './HeldTablet';
import { VIEW_DISTANCE } from '../extras/world/viewDistance';
import { release } from '../wasm/mv_client_web';

const get = (id: string) => document.getElementById(id)!;
const input = (id: string) => get(id) as HTMLInputElement;
const touch = () => document.body.classList.contains('touch');

export function read(key: string): string | null {
  try { return localStorage.getItem('lobby.' + key); } catch { return null; }
}

export function save(key: string, value: string): void {
  try { localStorage.setItem('lobby.' + key, value); } catch { /* Session only. */ }
}

const desktop = [
  ['Look', 'Click, then move the mouse'], ['Move', 'W A S D or arrows'], ['Run', 'Shift'],
  ['Jump / rise', 'Space'], ['Fly', 'F'], ['Crouch / descend', 'C'],
  ['Camera', 'V or scroll'], ['Wave outside / block action', 'E'], ['Open / close tablet', 'Tab'],
  ['Navigate tablet', '↑ ↓ and Enter'], ['Chat', 'Enter, then Enter to send'],
  ['Diagnostics', 'I'], ['Release mouse', 'Esc'], ['Leave a block', 'Tab, then Leave block'],
];
const mobile = [
  ['Move', 'Left stick'], ['Run', 'Push farther'], ['Look', 'Drag'], ['Jump / rise', 'A'],
  ['Fly', 'Double-tap A'], ['Camera', 'Pinch'], ['Crouch / descend', 'Hold ↓'],
  ['Wave outside', 'Place → Wave'], ['Leave a block', 'Tablet → Leave block'], ['Chat', 'Speech button, top right'],
];

export class Tablet {
  readonly dialog = get('holder') as HTMLDialogElement;
  readonly held: HeldTablet;
  readonly #tabs = this.dialog.querySelectorAll('nav button');
  #audio?: (level: number) => void;
  #resumeLock = false;
  #voice?: VoicePanel;
  #own?: OwnBlockPanel;
  #people?: PeoplePanel;
  #chat?: ChatBox;

  constructor(readonly world: World, replay: () => void) {
    this.held = new HeldTablet(world, this.dialog, get('face'));
    for (const tab of this.#tabs) tab.addEventListener('click', () => this.#select(tab));
    get('tablet').addEventListener('click', () => this.open());
    get('close').addEventListener('click', () => this.close());
    // Both ends of the press: a drag that begins on the tablet and slips off its edge leaves it open.
    let beside = false;
    const misses = (event: Event) => !(event.target as Element).closest('#face');
    this.dialog.addEventListener('pointerdown', event => { beside = misses(event); });
    this.dialog.addEventListener('click', event => {
      if (beside && misses(event)) this.close();
    });
    this.dialog.addEventListener('cancel', event => {
      event.preventDefault();
      this.close();
    });
    window.addEventListener('keydown', this.#key, true);
    get('replay').addEventListener('click', () => {
      this.close();
      replay();
    });
    get('wave').addEventListener('click', () => this.close());
    // The page's own way out of a block, which no program has a say in.
    get('leave-block').addEventListener('click', () => {
      this.world.interiors.leave();
      this.close();
    });
    get('share').addEventListener('click', () => void this.#share());
    const safe = new URLSearchParams(location.search).has('safemode');
    if (safe) {
      get('safe').querySelector('span')!.textContent = 'Leave safe mode';
      get('safe').querySelector('small')!.textContent = 'Reload with block programs';
    }
    get('safe').addEventListener('click', () => this.#reload('safemode', !safe));
    get('clear').addEventListener('click', () => {
      get('confirm').hidden = false;
      get('clear').hidden = true;
      get('cancel').focus();
    });
    get('cancel').addEventListener('click', () => {
      this.#reset();
      get('clear').focus();
    });
    get('forget').addEventListener('click', () => this.#reload('forget', true));

    const speed = input('speed');
    speed.value = read('speed') ?? '100';
    world.controls.sensitivity = speed.valueAsNumber / 100;
    speed.oninput = () => {
      world.controls.sensitivity = speed.valueAsNumber / 100;
      save('speed', speed.value);
    };
    const volume = input('volume');
    volume.value = read('volume') ?? '100';
    volume.oninput = () => {
      this.#audio?.(volume.valueAsNumber / 100);
      save('volume', volume.value);
    };
    // How far one sees follows the graphics quality until it is chosen here; choosing a quality again gives it back.
    const distance = input('distance');
    distance.min = String(VIEW_DISTANCE.min);
    distance.max = String(VIEW_DISTANCE.max);
    const showDistance = () => {
      distance.value = String(world.graphics.viewDistance);
      get('distance-value').textContent = `${world.graphics.viewDistance} m`;
    };
    const chosen = Number(read('distance'));
    if (chosen) world.graphics.setViewDistance(chosen);
    distance.oninput = () => {
      world.graphics.setViewDistance(distance.valueAsNumber);
      get('distance-value').textContent = `${world.graphics.viewDistance} m`;
      save('distance', String(world.graphics.viewDistance));
    };
    // The boxes of blocks on the street, on unless turned off here.
    const outlines = this.dialog.querySelectorAll('button[data-outlines]');
    const outline = (on: boolean) => {
      world.graphics.blockOutlines = on;
      for (const option of outlines) option.setAttribute('aria-pressed', String((option.getAttribute('data-outlines') === 'on') === on));
    };
    outline(read('outlines') !== 'off');
    for (const option of outlines) option.addEventListener('click', () => {
      const value = option.getAttribute('data-outlines')!;
      outline(value === 'on');
      save('outlines', value);
    });
    const choices = this.dialog.querySelectorAll('button[data-quality]');
    const choose = (value: string | null) => {
      const quality = value === 'low' || value === 'high' ? value : 'auto';
      world.graphics.setQuality(quality);
      for (const option of choices) option.setAttribute('aria-pressed', String(option.getAttribute('data-quality') === quality));
      showDistance();
    };
    choose(read('quality'));
    for (const option of choices) option.addEventListener('click', () => {
      const quality = option.getAttribute('data-quality')!;
      world.graphics.setViewDistance(null);
      save('distance', '');
      choose(quality);
      save('quality', quality);
    });
  }

  start(): void {
    // Which release this page is (docs/versions.md), as the network's module says once it has loaded.
    void this.world.network.loaded.then(() => {
      const line = get('release');
      line.textContent = `Release ${release()}`;
      line.hidden = false;
    }, () => {});
    // A page of tests may run without an account or chat, as without placing.
    if (this.world.account) this.#people = new PeoplePanel(this.world, () => this.close());
    if (this.world.chat) this.#chat = new ChatBox(this.world, () => this.dialog.open, () => {
      this.open();
      if (!this.dialog.open) return;
      this.#select(this.dialog.querySelector('[aria-controls=people]')!);
      if (!this.world.account.me) get('new-name').focus({ preventScroll: true });
    });
    if (this.world.ownBlock?.possible) this.#own = new OwnBlockPanel(this.world, () => this.close(false));
    if (!this.world.voice) return;
    this.#voice = new VoicePanel(this.world, () => {
      this.open();
      if (this.dialog.open) this.#select(this.dialog.querySelector('[aria-controls=voices]')!);
    });
  }

  draw(): void {
    this.#voice?.draw();
    this.#chat?.draw();
    if (this.dialog.open) this.held.draw();
  }

  /** The owner of the master gain can attach at any time. */
  audio(set?: (level: number) => void): void {
    this.#audio = set;
    input('volume').disabled = !set;
    get('sound-note').hidden = !!set;
    set?.(input('volume').valueAsNumber / 100);
  }

  readonly #key = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const toggle = event.key === 'Tab' && !event.shiftKey;
    if (this.dialog.open) {
      if (toggle || event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) this.close();
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        // Leave Left/Right to sliders and Shift+Tab to the browser.
        event.preventDefault();
        const items = [...this.dialog.querySelectorAll<HTMLElement>('button:enabled, input:enabled')]
          .filter(item => item.getClientRects().length);
        const index = items.findIndex(item => item === document.activeElement);
        const step = event.key === 'ArrowDown' ? 1 : -1;
        items[(index + step + items.length) % items.length]?.focus();
      }
      return;
    }
    if (toggle && (document.activeElement === document.body || document.pointerLockElement)) {
      event.preventDefault();
      if (!event.repeat) this.open();
    }
  };

  open(): void {
    if (this.dialog.open || document.body.classList.contains('loading')) return;
    this.#chat?.close(false);
    this.#chat?.closeCard();
    this.#resumeLock = !!document.pointerLockElement;
    this.#reset();
    get('speed-label').textContent = touch() ? 'Look speed' : 'Mouse speed';
    get('bindings').replaceChildren(...(touch() ? mobile : desktop).flatMap(([action, keys]) => {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = action;
      dd.textContent = keys;
      return [dt, dd];
    }));
    this.held.raise();
    get('close').focus({ preventScroll: true });
  }

  close(resume = true): void {
    if (!this.dialog.open) return;
    // The browser may otherwise keep focus on a hidden button until the next frame.
    this.dialog.querySelector<HTMLElement>(':focus')?.blur();
    this.held.lower();
    get('tablet').blur();
    const canvas = this.world.graphics.renderer.domElement;
    if (resume && this.#resumeLock) {
      (canvas.requestPointerLock() as Promise<void> | undefined)?.catch(() => {});
    }
  }

  #select(tab: Element): void {
    this.#reset();
    get('title').textContent = tab.textContent!.trim();
    for (const item of this.#tabs) {
      if (item === tab) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
      const page = get(item.getAttribute('aria-controls')!);
      page.hidden = item !== tab;
      if (!page.hidden) page.scrollTop = 0;
    }
    this.#people?.draw();
  }

  #reset(): void {
    get('confirm').hidden = true;
    get('clear').hidden = false;
    get('copied').textContent = '';
    get('own-said').textContent = '';
    get('address').hidden = true;
    this.#people?.reset();
  }

  #at(): string {
    const { position: { x, z }, yaw } = this.world.entities.player.body;
    return [x.toFixed(2), z.toFixed(2), (yaw * 180 / Math.PI % 360).toFixed(1)].join(',');
  }

  #reload(key: string, enabled: boolean): void {
    const url = new URL(location.href);
    url.searchParams.delete('forget');
    url.searchParams.set('at', this.#at());
    if (enabled) url.searchParams.set(key, '');
    else url.searchParams.delete(key);
    location.replace(url.href);
  }

  async #share(): Promise<void> {
    // Omit session options, especially node overrides and destructive reload flags.
    const url = location.origin + location.pathname + '?at=' + this.#at();
    try {
      await navigator.clipboard.writeText(url);
      get('copied').textContent = 'Link copied';
    } catch {
      const field = input('address');
      field.value = url;
      field.hidden = false;
      field.select();
    }
  }

  destroy(): void {
    window.removeEventListener('keydown', this.#key, true);
    this.close(false);
    this.#voice?.destroy();
    this.#people?.destroy();
    this.#chat?.destroy();
    this.#own?.destroy();
    this.held.destroy();
  }
}

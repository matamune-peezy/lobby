// What the page does when its graphics device is lost: it loads itself anew where the person stands, and
// a block whose inside may have been drawing at this loss and at one shortly before is not run again for
// a while.
//
// A device is lost when the driver resets, when the browser ends its GPU process (Chromium does so when
// that process hangs or crashes), or when the GPU itself hangs. three draws nothing more after that, and
// the page stood frozen until somebody loaded it again. Measured in Chromium with the GPU process of a
// test browser killed: the same page had a new adapter and device within a moment, so a page loaded anew
// draws again. After four losses in about twelve seconds the browser gave no page WebGPU or WebGL any
// more, a reload included, until it was started again. So a block whose drawing takes the GPU down must
// not be drawn again and again. But a loss is as often nobody's doing (a driver update, another tab that
// took the GPU down, a browser that ended its GPU process, a laptop that changed its GPU), so one loss
// blames nobody. Every owner whose inside was entered or held (starting, or ready and so perhaps still
// being built in the background) is handed to the crash guard (../sandbox/guard `lost`), which
// remembers them for ten minutes across the reload. An owner handed to it again within that time, at
// another loss, is blamed, and no page runs its programs for ten minutes after. The guard is told when
// this page began, too: when the browser ends its GPU process every tab loses its device at once, and two
// tabs that drew the same block then tell of one loss, not two. So a block that takes the GPU down each
// time it is drawn costs two losses where it cost one, and a block that happened to be drawn when the
// GPU went for another reason stays open.
//
// The page is loaded anew at most once in `RELOAD_EVERY_MS`, a stamp in the tab's session storage
// saying when it last was. A second loss within that time is not loaded anew: either it is not one
// block's doing, or the block drawn at the first was drawn again. It is told to the guard all the same,
// which blames a block drawn at both, so the person who loads the page again finds that block closed.
// The page says so in its line and stays as it is, for the person to load it again. Before
// the person has arrived that line is hidden under the arrival screen, so the screen is told that the
// page could not start (the `lobby-failed` event of ./ClientHud) and says so itself.
//
// A device lost while the page starts, before this system listens, is answered in the same way:
// ./ClientGraphics says such a loss once every system has been started. Nobody is remembered or blamed
// then, as no inside has been entered or held yet.
//
// The page is loaded anew with `?at=` of where the person stands and looks (../extras/world/parseStart), and
// every other part of its address as it was. Whatever lives only in this page goes with it: the voice
// links, and a block the person hosts from this tab (./ClientOwnBlock), which nobody can visit until
// they draw it again.

import { System } from './System';

/** The least time between two loads of the page that a lost device causes, in milliseconds. */
export const RELOAD_EVERY_MS = 120_000;

/** Where the tab keeps when the page was last loaded anew for a lost device. */
const STAMP_KEY = 'mv.gpu-reload';

/** What `ClientRecovery` emits. */
export interface RecoveryEvents {
  /** A line for the person about the graphics, which the page shows where it says why something stopped. */
  said: [text: string];
}

/** The page's answer to a lost graphics device, as a system: it listens from `start` on. */
export class ClientRecovery extends System<RecoveryEvents> {
  /** Whether a loss was heard already: three may say so more than once, and the page answers once. */
  #lost = false;

  start(): void {
    this.world.graphics.on('lost', (message) => void this.#recover(message));
  }

  /** The owners whose insides may have been drawing when the device was lost: entered, or held and not failed. */
  drawing(): string[] {
    return [...new Set(this.world.interiors.list().filter(({ state }) => state !== 'failed').map(({ owner }) => owner))];
  }

  async #recover(message: string): Promise<void> {
    if (this.#lost) return;
    this.#lost = true;
    console.warn(`the graphics device was lost: ${message}`);
    const owners = this.drawing();
    // The guard is the sandbox's, loaded with the first program. With no inside held there is nobody to
    // remember or blame. It is told before the page decides whether to load itself again, so a second
    // loss blames as well when the page stays as it is.
    if (owners.length > 0) {
      try {
        const blamed = (await import('../sandbox/guard')).lost(owners, performance.timeOrigin);
        if (blamed.length > 0) console.warn(`blamed for the lost graphics, drawn at a loss before too: ${blamed.map((owner) => owner.slice(0, 8)).join(', ')}`);
      } catch (error) {
        console.error('the blocks drawn when the graphics were lost could not be told to the guard', error);
      }
    }
    const now = Date.now();
    let last = 0;
    try {
      last = Number(sessionStorage.getItem(STAMP_KEY)) || 0;
    } catch {
      // No store: the page is loaded anew once, and the next loss is said only if the store came back.
    }
    if (now - last < RELOAD_EVERY_MS && now >= last) {
      this.emit('said', 'The graphics stopped again. Load the page again to go on');
      if (!this.world.arrival.ready) window.dispatchEvent(new Event('lobby-failed'));
      return;
    }
    try {
      sessionStorage.setItem(STAMP_KEY, String(now));
    } catch {
      // As above.
    }
    this.emit('said', 'The graphics stopped. Loading the page again');
    location.replace(this.address());
  }

  /** The page's address with `at` set to where the person stands and which way they look. */
  address(): string {
    const { position: { x, z }, yaw } = this.world.entities.player.body;
    const url = new URL(location.href);
    url.searchParams.set('at', [x.toFixed(2), z.toFixed(2), ((yaw * 180) / Math.PI % 360).toFixed(1)].join(','));
    return url.href;
  }
}

declare module '../World' {
  interface Systems {
    recovery: ClientRecovery;
  }
}

// A host that runs in a tab, beside the visitor's world of the same page.
//
// It is the world a host in Node is (../../createHostWorld), with what a page has put in for what Node has: the
// browser's connections (../transport/BrowserTransport), the page's sandbox for the check and the program's host half
// (./TabCheck, ./TabHalf), a worker's clock (./TabTicks), and the page's IndexedDB for what the half keeps (./TabStore).
//
// So a page whose person hosts is two clients of one identity, each with a device key and connections of its own.
// A node tells no client of its own block and takes no client for its own visitor, so this is what lets the person see and enter their
// block like anybody else, and nothing of the visitor's half knows the difference.

import { createHostWorld, HOST_TICK_MS } from '../../createHostWorld';
import type { FolderCheck, FolderSource, Placing } from '../../systems/HostBlock';
import type { World } from '../../World';
import { packProgram } from '../../wasm/mv_client_web';
import { createBlockFormat } from '../host/HostFolder';
import type { Transport } from '../transport/Transport';
import { tabHalf } from './TabHalf';
import { openTabStore, tabStoreName } from './TabStore';
import type { TabStore } from './TabStore';
import { tabTicks } from './TabTicks';

/** How many visitors a block hosted by a tab takes at once: as many as one hosted by `mv-host` does unless it is told otherwise. */
export const TAB_VISITORS = 16;

/** What a tab's host is made of. */
export interface TabHostOptions {
  /** The connections, of its own: a transport is one client's. */
  transport: Transport;
  identity: { rootSeed: Uint8Array; deviceSeed: Uint8Array };
  blockId: string;
  folder: FolderSource;
  /** The ground it is to find: the box it stood in, or the nearest free to a point. */
  place: Placing;
  check: FolderCheck;
}

/**
 * Makes the host's world, not started: `await start()` has it claim its ground and serve the folder, and `stop()`
 * ends the world and then closes the half's store, which writes what the half wrote last.
 */
export function createTabHost({ transport, identity, blockId, folder, place, check }: TabHostOptions): { world: World; start(): Promise<void>; stop(): void } {
  const world = createHostWorld();
  let store: TabStore | undefined;
  let stopped = false;
  return {
    world,
    async start(): Promise<void> {
      // The store is read whole before the world starts, since a half is handed what it holds as it starts.
      const opened = await openTabStore(tabStoreName(identity.rootSeed, blockId));
      if (stopped) return opened.close();
      store = opened;
      await world.init({
        transport,
        identity,
        client: 'host',
        tickMs: HOST_TICK_MS,
        ticks: tabTicks,
        hosting: { place, waitForProgram: true, maxVisitors: TAB_VISITORS, folder, format: createBlockFormat(packProgram), check },
        hostPrograms: { start: tabHalf, store },
      });
    },
    stop(): void {
      stopped = true;
      world.destroy();
      store?.close();
    },
  };
}

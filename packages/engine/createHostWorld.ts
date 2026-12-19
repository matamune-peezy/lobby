// A host world: the world of a client that draws nothing and hosts one block. It is made of four
// systems, the ticker that drives it, the network, the hosting that claims the block and serves its
// folder, and the host's side of the block's program, which runs the program's host half and is what it
// and the visitors' copies talk through. Nothing here needs a page or Node: the transport, the folder,
// the keys and what starts a host half all come in with the options, so the same world can be made
// wherever those can be given. Beside ./createClientWorld this is the one file that imports systems'
// classes.

import { World } from './World';
import type { WorldOptions } from './World';
import { HostBlock } from './systems/HostBlock';
import type { HostingOptions } from './systems/HostBlock';
import { HostPrograms } from './systems/HostPrograms';
import { Network } from './systems/Network';
import type { GivenIdentity } from './systems/Network';
import { HostTicker } from './systems/HostTicker';
import type { NodeAddress, Transport } from './extras/transport/Transport';

/**
 * How often a host world is to be ticked for a program's host half to get the twenty ticks a second it is
 * promised, in milliseconds: the `tickMs` a host hands its world. A world ticked more slowly runs the same,
 * and its program's host half is ticked as often as the world is.
 */
export { HALF_TICK_MS as HOST_TICK_MS } from './extras/host/HostProgramRules';

/**
 * What `init` of a host world is given: the options of its four systems, with those a host cannot do
 * without made required. `hosting` is read by `HostBlock`, `hostPrograms` by `HostPrograms` and `tickMs`, of
 * `WorldOptions`, by the `HostTicker`; everything else is the network's, and is described where the network
 * declares it. A host that leaves `hostPrograms` out, or gives it nothing to start a host half with,
 * serves its block with no host half: the program then runs at its visitors alone.
 */
export interface HostWorldOptions extends WorldOptions {
  /**
   * The connections to the nodes and the links to the peers: a transport that connects to a node when it
   * is told (`Transport.connectNode`). A host in Node brings its own.
   */
  transport: Transport;

  /**
   * Who hosts: the person's root seed, the same in every client of theirs, or a certificate a page of theirs
   * signed for this host (`GivenIdentity`), and `deviceSeed`, this host. A host that keeps its device seed takes
   * its own session over when it starts again.
   */
  identity: GivenIdentity;

  /** Says that the client is a host: it visits no block, keeps content by a host's budgets and holds a certificate for thirty days. */
  client: 'host' | 'standalone';

  /** The nodes of the world, each by its id in hex and its WebSocket address. They are the world's whole list, until `Network.setNodes` gives another. */
  nodes: NodeAddress[];

  /** The block to host and the folder to serve in it. */
  hosting: HostingOptions;
}

/**
 * Makes a host world, not yet initialised: `await world.init(options)` with `HostWorldOptions` starts it,
 * and `world.destroy()` ends it (see `HostBlock.left` for when the goodbye is over). `init` fails if the
 * client state machine cannot be made, and who the host is can be read from `world.network` once it is done.
 *
 * The order of the systems is part of the promise. The ticker comes first, so its first tick is waited for
 * only once everything has started. The network comes before the hosting, so that in a tick the hosting
 * finds what the network heard in that tick, and so that, when the world ends, the hosting gives its block
 * up and says goodbye while the network is still whole. The host's side of the program comes last: it
 * listens to both, and when the world ends it stops the program's host half before the block is given up.
 */
export function createHostWorld(): World {
  const world = new World();
  world.register('ticker', HostTicker);
  world.register('network', Network);
  world.register('hosting', HostBlock);
  world.register('hostPrograms', HostPrograms);
  return world;
}

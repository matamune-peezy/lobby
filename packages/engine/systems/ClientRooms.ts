// The street and the inside of a block are rooms: the nodes introduce only those in the same one to each other
// (`Rooms` in shared/proto), so whoever is on the street is sent nothing of the people inside, nor the other way.
//
// This tells the network what the person sees, which is what decides their room. It is what is drawn and not where
// they stand: in a block that has no inside to draw, or not yet, they are on the street and meet who is there.
//
// And since nobody on the street sees the people inside, it has every block say how many there are.

import { System } from './System';

export class ClientRooms extends System {
  start(): void {
    const { network, entities } = this.world;
    network.on('peopleInside', (host, people) => entities.blocks.get(host)?.inside(people));
  }

  /** The network is told when it changes, and only then. */
  postUpdate(): void {
    this.world.network.setInside(this.world.interiors.drawn);
  }
}

declare module '../World' {
  interface Systems {
    rooms: ClientRooms;
  }
}

// Keep the current history entry shareable as the person walks and turns.
import { System } from './System';

export class ClientAddress extends System {
  #next = 0;

  postTick(): void {
    // Browsers limit how often a page can change its history. Sample twice a second
    // and leave the entry alone while the person stands still.
    if (this.world.time < this.#next) return;
    this.#next = this.world.time + 0.5;
    const url = this.current();
    if (url.href === location.href) return;
    try {
      history.replaceState(history.state, '', url);
    } catch {
      // A browser that refuses the change must still let the person walk and copy a link.
    }
  }

  /** A reload keeps the page's options, including any nodes named in the address. */
  current(): URL {
    const url = new URL(location.href);
    url.searchParams.delete('at');
    const options = url.searchParams.toString();
    url.search = this.#place() + (options ? '&' + options : '');
    return url;
  }

  /** Copy link leaves out session options and takes the position at the moment of the click. */
  share(): string {
    return location.origin + location.pathname + '?' + this.#place();
  }

  #place(): string {
    const { position: { x, z }, yaw } = this.world.entities.player.body;
    // Keep centimetres and tenths of a degree, without trailing zeros or escaped commas.
    const degrees = yaw * 180 / Math.PI % 360;
    return `at=${Number(x.toFixed(2))},${Number(z.toFixed(2))},${Number(degrees.toFixed(1))}`;
  }
}

declare module '../World' {
  interface Systems {
    address: ClientAddress;
  }
}

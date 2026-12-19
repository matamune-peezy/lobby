// Only the player's world reports presence. A tab hosting a block has its own connection.
import { read, save } from '../ui/Tablet';
import { System } from './System';

export class ClientPresence extends System {
  start(): void {
    const { network, arrival } = this.world;
    const button = document.querySelector<HTMLButtonElement>('#share-name');
    let share = read('share-name') === 'yes';
    const show = () => {
      if (!button) return;
      button.setAttribute('aria-pressed', String(share));
      button.querySelector('small')!.textContent = share ? 'On' : 'Off';
    };
    show();
    button?.addEventListener('click', () => {
      share = !share;
      save('share-name', share ? 'yes' : 'no');
      show();
      if (arrival.ready) network.setPresence(share);
    });
    arrival.on('ready', () => network.setPresence(share));
  }
}

declare module '../World' {
  interface Systems {
    presence: ClientPresence;
  }
}

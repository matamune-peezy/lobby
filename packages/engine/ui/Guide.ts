import type { World } from '../World';
import { read, save } from './Tablet';

// The caller chooses the nearest eligible action and clears it on removal or
// leaving range. A button must not survive a change of visit.
export interface BlockAction {
  host: string;
  label: string;
  trigger(): void;
}

export class Guide {
  readonly #button = document.getElementById('action')!;
  readonly #hint = document.getElementById('hint')!;
  #current?: BlockAction;
  #look = false;
  #walk = false;
  #jump = false;
  #done = read('tour') === 'done';
  #shown = '';
  #last = 0;

  constructor(readonly world: World) {
    this.#button.addEventListener('click', () => {
      this.#button.blur();
      this.activate(false);
    });
    world.controls.on('looked', () => { this.#look = true; });
  }

  action(action?: BlockAction): void {
    this.#current = action;
    const text = this.#button.querySelector('bdi')!;
    const label = action?.label ?? '';
    text.textContent = typeof label === 'string'
      ? Array.from(label.slice(0, 160).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')).slice(0, 40).join('').trim()
      : '';
    this.#button.hidden = !text.textContent || !action || !this.#eligible(action);
  }

  #eligible(action: BlockAction): boolean {
    const { interiors } = this.world;
    return !interiors.steering && interiors.drawn === action.host;
  }

  activate(held: boolean): boolean {
    const action = this.#current;
    if (this.#button.hidden || !action || !this.#eligible(action)) return false;
    if (!held) action.trigger();
    return true;
  }

  replay(): void {
    this.#look = this.#walk = this.#jump = this.#done = false;
    this.#last = 0;
    save('tour', 'started');
  }

  update(): void {
    const { interiors, controls, entities: { player }, mounts, time } = this.world;
    if (this.#current && !this.#eligible(this.#current)) this.action();
    if (this.#done) return;
    if (interiors.drawn || interiors.steering) {
      this.#show('');
      return;
    }
    if (controls.input.x || controls.input.z) this.#walk = true;
    if (controls.input.lift > 0 && player.body.velocity.y > 0) this.#jump = true;
    const phone = document.body.classList.contains('touch');
    if (!this.#look && !this.#walk) this.#show(phone ? 'Drag to look around' : document.pointerLockElement ? 'Move the mouse to look around' : 'Click to look around');
    else if (!this.#walk) this.#show(phone ? 'Push the stick to move' : 'Move', 'WASD');
    else if (!this.#jump && mounts?.riding) this.#show('');
    else if (!this.#jump) this.#show(phone ? 'Tap A to jump' : 'Jump', 'Space');
    else {
      this.#last ||= time;
      if (time - this.#last < 4) this.#show('Walk into a block to explore');
      else if (time - this.#last < 8) this.#show(phone ? 'Tap the tablet for settings and controls' : 'Open tablet', 'Tab');
      else this.#finish();
    }
  }

  #finish(): void {
    this.#done = true;
    this.#show('');
    save('tour', 'done');
  }

  #show(message: string, key?: string): void {
    if (this.#shown === message) return;
    this.#shown = message;
    this.#hint.replaceChildren();
    if (key && !document.body.classList.contains('touch')) {
      const cap = document.createElement('kbd');
      cap.textContent = key;
      this.#hint.append(cap, ' ');
    }
    this.#hint.append(message);
  }
}

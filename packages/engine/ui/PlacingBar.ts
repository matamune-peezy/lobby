import type { World } from '../World';

const get = (id: string) => document.getElementById(id)!;

/** The line and the buttons at the bottom while somebody places their block. What they do is ClientPlacing's. */
export class PlacingBar {
  readonly #bar = get('placing');
  readonly #size = get('placing-size');
  readonly #hint = get('placing-hint');
  readonly #draw = get('placing-draw');
  readonly #take = get('placing-take') as HTMLButtonElement;
  readonly #unsubscribe: () => void;

  constructor(readonly world: World) {
    const { placing } = world;
    const on = (button: HTMLElement, act: () => void) => button.addEventListener('click', () => {
      // Space and Enter are the world's again at once, and no second click.
      button.blur();
      act();
    });
    on(this.#draw, () => placing.press());
    on(this.#take, () => placing.take());
    on(get('placing-cancel'), () => placing.cancel());
    on(get('placing-lower'), () => placing.higher(-1));
    on(get('placing-higher'), () => placing.higher(1));
    this.#unsubscribe = placing.on('changed', () => this.#render());
    document.addEventListener('pointerlockchange', this.#render);
  }

  readonly #render = (): void => {
    const status = this.world.placing.status();
    this.#bar.hidden = !status;
    if (!status) return;
    const { phase, size: [width, depth, height] } = status;
    const size = `${width} × ${depth} m, ${height} m high`;
    if (this.#size.textContent !== size) this.#size.textContent = size;
    const touch = document.body.classList.contains('touch');
    const hint = touch
      ? { aim: 'Look at where a corner goes, then draw', draw: 'Look at the corner across from it', stands: 'Put it here, or draw it again' }
      : document.pointerLockElement
        ? { aim: 'Hold the mouse button and draw your box', draw: 'Let go when it is right', stands: 'Enter puts it here. Draw again for another' }
        : { aim: 'Click the world, then draw your box', draw: 'Let go when it is right', stands: 'Put it here, or draw it again' };
    if (this.#hint.textContent !== hint[phase]) this.#hint.textContent = hint[phase];
    this.#draw.textContent = { aim: 'Draw', draw: 'Done', stands: 'Draw again' }[phase];
    this.#take.disabled = phase === 'draw';
  };

  destroy(): void {
    this.#unsubscribe();
    document.removeEventListener('pointerlockchange', this.#render);
  }
}

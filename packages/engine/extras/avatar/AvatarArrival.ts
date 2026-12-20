// A single simulated peer. Only the wait for each appearance is simulated.
// The peer keeps sending poses through the ordinary crowd benchmark.
import type { ClientCrowd } from '../../systems/ClientCrowd';
import type { Avatar } from './Avatar';
import { detailed, look, small } from './AvatarAnime';

export class AvatarArrival {
  readonly #panel = document.createElement('section');
  readonly #crowd: ClientCrowd;
  readonly #steps: HTMLButtonElement[];
  readonly #speed: HTMLSelectElement;
  readonly #progress: HTMLElement;
  #avatar?: Avatar;
  #index = 0;
  #stage = -1;
  #elapsed = 0;
  #playing = true;

  constructor(crowd: ClientCrowd) {
    this.#crowd = crowd;
    this.#panel.id = 'avatar-arrival';
    this.#panel.setAttribute('aria-label', 'Avatar arrival');
    this.#panel.innerHTML = `
      <div><strong>Avatar arrival</strong>
        <select aria-label="Simulated loading time">
          <option value="0.6">Fast · 0.6s</option>
          <option value="4" selected>Normal · 4s</option>
          <option value="10">Slow · 10s</option>
        </select>
      </div>
      <div role="group" aria-label="Hold at stage">
        <button>Ghost</button><button>Base</button><button>Detail</button>
      </div>
      <div class="track"><i></i></div>
      <div class="actions"><button>Replay</button><button>Next avatar →</button></div>
      <small>Simulated loading · Tap a stage to hold</small>`;
    this.#steps = Array.from(this.#panel.querySelectorAll('[role=group] button'));
    this.#speed = this.#panel.querySelector('select')!;
    this.#progress = this.#panel.querySelector('i')!;
    this.#speed.onchange = () => this.#replay();
    this.#steps.forEach((button, stage) => {
      button.onclick = () => {
        this.#playing = false;
        this.#show(stage);
        this.#progress.style.transform = `scaleX(${stage / 2})`;
      };
    });
    const [replay, next] = this.#panel.querySelectorAll<HTMLButtonElement>('.actions button');
    replay.onclick = () => this.#replay();
    next.onclick = () => {
      this.#index = (this.#index + 1) % 32;
      this.#replay();
    };
  }

  start(avatar: Avatar): void {
    this.#avatar = avatar;
    this.#crowd.showcase = true;
    this.#replay();
    document.body.append(this.#panel);
  }

  #replay(): void {
    this.#elapsed = 0;
    this.#playing = true;
    this.#progress.style.transform = 'scaleX(0)';
    this.#show(0);
  }

  #show(stage: number): void {
    if (stage === this.#stage) return;
    const avatar = this.#avatar!;
    if (stage === 0) avatar.wear();
    else if (!avatar.design) {
      const recipe = look(this.#index);
      const drawing = small(recipe);
      avatar.wear(drawing);
      this.#crowd.detail.recipes.set(avatar.design!, {
        template: this.#index, coat: recipe.coat, build: () => detailed(recipe),
      });
    }
    this.#crowd.high = stage === 2;
    this.#stage = stage;
    this.#steps.forEach((button, i) => button.setAttribute('aria-pressed', String(i === stage)));
  }

  update(delta: number): void {
    if (!this.#playing || document.hidden || document.body.classList.contains('loading')) return;
    this.#elapsed += delta;
    const fraction = Math.min(1, this.#elapsed / Number(this.#speed.value));
    this.#progress.style.transform = `scaleX(${fraction})`;
    this.#show(fraction < 0.4 ? 0 : fraction < 1 ? 1 : 2);
    if (fraction === 1) this.#playing = false;
  }

  destroy(): void {
    this.#panel.remove();
  }
}

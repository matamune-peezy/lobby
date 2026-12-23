import { preview } from '../extras/avatar/EmotePreview';
import type { Emote } from '../extras/avatar/EmoteDesign';

/** Index clockwise from twelve. The unselected centre lets a release cancel. */
export function sector(x: number, y: number): number {
  if (Math.hypot(x, y) < 16) return -1;
  return (Math.round(Math.atan2(x, -y) * 4 / Math.PI) + 8) % 8;
}

/** Each slot shows the same pose in the tablet and on the wheel. */
export function emoteIcon(): HTMLCanvasElement {
  const icon = document.createElement('canvas');
  icon.className = 'emote-icon';
  icon.width = icon.height = 128;
  return icon;
}

export function drawIcon(icon: HTMLCanvasElement, clip: Emote): void {
  preview(icon, clip, Math.min(0.27, clip.duration / 2));
}

export class EmoteWheel {
  readonly element = document.createElement('div');
  readonly #centre = document.createElement('div');
  readonly #title = document.createElement('strong');
  readonly #hint = document.createElement('span');
  readonly #items = Array.from({ length: 8 }, (_, i) => {
    const item = document.createElement('div'), icon = emoteIcon(), label = document.createElement('span');
    item.className = 'emote-slot';
    const angle = i * Math.PI / 4;
    item.style.left = 50 + 37 * Math.sin(angle) + '%';
    item.style.top = 50 - 37 * Math.cos(angle) + '%';
    item.append(icon, label);
    this.element.append(item);
    return { item, icon, label };
  });
  #x = 0;
  #y = 0;
  selected = -1;
  #clips: Emote[] = [];
  #playing?: Emote;
  #last = 0;
  readonly #still = matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor() {
    this.element.id = 'emote-wheel';
    this.element.hidden = true;
    this.#centre.className = 'emote-centre';
    this.#centre.append(this.#title, this.#hint);
    this.element.append(this.#centre);
    document.body.append(this.element);
  }

  show(clips: Emote[], playing?: Emote): void {
    this.#clips = clips;
    this.#playing = playing;
    this.#x = this.#y = 0;
    this.selected = -1;
    this.#items.forEach(({ icon, label }, i) => {
      const clip = clips[i];
      label.textContent = clip.name;
      drawIcon(icon, clip);
    });
    this.#draw();
    this.element.hidden = false;
  }

  move(dx: number, dy: number): void {
    this.#x += dx;
    this.#y += dy;
    const length = Math.max(1, Math.hypot(this.#x, this.#y) / 90);
    this.#x /= length;
    this.#y /= length;
    this.aim(this.#x, this.#y);
  }

  aim(x: number, y: number, absolute = false): void {
    const selected = absolute && Math.hypot(x, y) < this.element.clientWidth * 0.16 ? -1 : sector(x, y);
    if (selected === this.selected) return;
    if (this.selected >= 0) {
      const clip = this.#clips[this.selected];
      drawIcon(this.#items[this.selected].icon, clip);
    }
    this.selected = selected;
    this.#draw();
  }

  animate(now: number): void {
    if (this.#still || this.selected < 0 || now - this.#last < 0.05) return;
    this.#last = now;
    const clip = this.#clips[this.selected];
    preview(this.#items[this.selected].icon, clip, now % clip.duration);
  }

  #draw(): void {
    const clip = this.#clips[this.selected];
    this.#items.forEach(({ item }, i) => item.classList.toggle('chosen', i === this.selected));
    this.#title.textContent = clip?.name ?? 'Emotes';
    this.#title.classList.toggle('long', this.#title.textContent.length > 10);
    this.#hint.textContent = !clip ? 'Aim to choose' : clip.loop && clip === this.#playing ? 'Release to stop' : 'Release to play';
  }
}

// Somebody's name over their head: a panel like any other, so that all names are drawn in one go with whatever else is
// written in the world. Which names are seen, and how clearly, ../systems/ClientPanels says by how near they are.

import type { NodeData } from './Node';
import { UI } from './UI';
import { UIText } from './UIText';

export interface NametagData extends NodeData {
  label?: string;
}

export class Nametag extends UI {
  readonly #text: UIText;

  constructor({ label = '', ...data }: NametagData = {}) {
    // White and bold over nothing, 0.3 m to 100 pixels: letters about 8 cm high.
    super({ ...data, size: 0.003, billboard: 'full' });
    this.#text = new UIText({ value: label, fontSize: 27, fontWeight: 700, color: '#fff' });
    this.add(this.#text);
  }

  get label(): string {
    return this.#text.value;
  }

  set label(label: string) {
    this.#text.value = label;
  }
}

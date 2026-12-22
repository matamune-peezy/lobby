import type { World } from '../World';
import { MOUNT_BYTES, MOUNT_TRIANGLES } from '../extras/avatar/MountDesign';
import { motorbike, mountText } from '../extras/avatar/MountKit';

const get = (id: string) => document.getElementById('mount-' + id)!;

/** The person's mount in the tablet: its two files, how it looks and how it goes, which are used as they are typed. */
export class MountPanel {
  readonly #off: () => void;

  constructor(world: World) {
    const mine = world.mounts;
    const look = get('file') as HTMLTextAreaElement, code = get('code') as HTMLTextAreaElement;
    get('reset').onclick = () => {
      look.value = mountText(motorbike.look);
      code.value = motorbike.ride;
      mine.writeLook(look.value);
      mine.writeCode(code.value, 0);
    };
    const sounds = get('sounds') as HTMLInputElement;
    sounds.checked = mine.sounds;
    sounds.onchange = () => mine.hear(sounds.checked);
    look.value = mine.look;
    code.value = mine.code;
    look.oninput = () => mine.writeLook(look.value);
    code.oninput = () => mine.writeCode(code.value);
    const draw = () => {
      const { lookError, codeError, design } = mine;
      for (const [id, error] of [['error', lookError], ['code-error', codeError]]) {
        get(id).textContent = error;
        get(id).hidden = !error;
      }
      get('state').textContent = `${design.bytes} / ${MOUNT_BYTES} bytes · ${design.triangles} / ${MOUNT_TRIANGLES} triangles` + (lookError ? ' · last good one' : '');
      get('code-state').textContent = codeError ? 'Stopped' : mine.ready ? 'Runs' : 'Starts when you get on or change it';
    };
    this.#off = mine.on('changed', draw);
    draw();
  }

  destroy(): void {
    this.#off();
  }
}

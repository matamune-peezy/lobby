// The check a host in a tab makes of a folder before it serves it: the program's `outside`, run once where the
// page runs every program, behind the same wall and held to the same rule as at a visitor. It says what the
// check of a host in Node says (apps/host/src/check.ts), in the same words, and finds the preview that is seen
// from far away as that one does.

import { runOutside } from '../../sandbox/program';
import type { Outside as Drawn } from '../../sandbox/program';
import type { Checked, FolderCheck } from '../../systems/HostBlock';
import { decodeShapes } from '../block/ExteriorShapes';
import { compressExterior, exteriorReport } from '../block/ExteriorDetail';
import { pack } from '../block/FacadePreview';

/** What the sandbox and the crash guard know the check by. */
const CHECK = 'own-check';

/** A line of a program's words with nothing in it that a terminal or an editor would take for more than text. */
const printable = (line: string): string => line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');

/** What a run of the outside amounts to for the folder, but for how far it `reach`es, which nobody asks for in a tab. It throws, saying why, if the page could not run it, which says nothing about the folder. */
export function checkedOf(outside: Drawn, inside: boolean, size: readonly number[], ms: number): Checked {
  if (outside.state === 'none') return { errors: [], outside: null, inside };
  if (outside.state === 'refused') return { errors: [`outside: REFUSED after building (${outside.code}): ${outside.message}`] };
  if (outside.state === 'failed') {
    if (outside.by === 'page' && outside.kind !== 'clock') throw new Error(outside.message);
    const at = outside.by === 'program' && outside.at ? `${outside.at}: ` : '';
    return { errors: [printable(`outside: FAILED while running (${outside.kind}): ${at}${outside.message}`)] };
  }
  const shapes = decodeShapes(new Uint8Array(outside.raw.buffer));
  return {
    errors: [],
    outside: { vertices: outside.raw.vertices, triangles: outside.raw.triangles, ms: Math.round(ms), reach: [] },
    facade: pack(shapes, [...size]),
    inside,
  };
}

/**
 * The check a world hosted by this tab goes by. `backend` is what the page draws with: the sandboxes are the
 * page's, and the next program that starts in one is told it.
 */
export const tabCheck = (backend: () => 'webgpu' | 'webgl2'): FolderCheck => async (reading, files) => {
  const { main, name, size } = reading;
  if (main === undefined || name === undefined || size === undefined) throw new Error('a folder that did not load cannot be checked');
  const began = performance.now();
  const { outside, inside } = await runOutside(
    {
      files: { main, files: [...files] },
      name: Uint8Array.from(name.match(/../g) ?? [], (pair) => parseInt(pair, 16)),
      host: CHECK,
      owner: CHECK,
      size,
    },
    backend(),
  );
  const checked = checkedOf(outside, inside, size, performance.now() - began);
  if (outside.state === 'drawn' && checked.outside) {
    const { compressedBytes, exterior } = await compressExterior(new Uint8Array(outside.raw.buffer));
    const detail = exteriorReport(compressedBytes);
    if (detail?.refused) return { errors: [`outside: REFUSED after building (exterior-size): ${detail.text}`] };
    checked.outside.compressedBytes = compressedBytes;
    checked.exterior = exterior;
  }
  return checked;
};

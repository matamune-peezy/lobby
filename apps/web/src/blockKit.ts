// What a block of one's own begins with (`ownBlock` in ./main.ts): the starter's files, and the guides that tell an
// agent how to go on, which the page puts into every folder the person opens. It is loaded once somebody hosts.

import { guideFiles } from 'mv-engine/extras/tab/TabFolder';
import { release } from 'mv-engine/wasm/mv_client_web';
import blockFile from '../../../dev/blocks/starter/block.json?raw';
import light from '../../../dev/blocks/starter/light.js?raw';
import program from '../../../dev/blocks/starter/main.js?raw';
import room from '../../../dev/blocks/starter/room.js?raw';
import contract from '../../../packages/engine/program.d.ts?raw';
import guide from '../../../docs/build.md?raw';

const files = (texts: Record<string, string>): Map<string, Uint8Array> =>
  new Map(Object.entries(texts).map(([path, text]) => [path, new TextEncoder().encode(text)]));

export const block = files({ 'block.json': blockFile, 'main.js': program, 'room.js': room, 'light.js': light });
// The page's network has loaded the client's WASM before anybody hosts, so it says which release this is.
export const guides = guideFiles(guide, contract, release());

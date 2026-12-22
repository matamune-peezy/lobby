// Puts the text of the sandbox worker together from its parts.
//
// The parts are evaluated inside the worker by ./boot.js in this order: three core (an ES module,
// imported from the worker's own memory), the node kit, ./remote.js, ./app.js, ./things.js, ./mv.js,
// ./css.js, ./panels.js, ./physics.js, ./writer.js, ./modules.js and ./outside.js (classic scripts). PhysX
// itself is not among them: the worker asks the gate for it when a program starts its physics (./boot.js, PHYSICS).
// The tables of ../wire.ts that the worker needs go with them as plain data, so that the worker and
// the gate read one text. Everything is handed to boot as the arguments of one function call, so the
// worker's global scope holds no name of the runtime for a program to read.
//
// This is apart from ./index.ts so that a test can put a worker together with a kit of its own
// (apps/web/tests/runtime). The page uses workerSource() of ./index.ts.
import threeCore from '../../node_modules/three/build/three.core.js?raw';
import appJs from './app.js?raw';
import bootJs from './boot.js?raw';
import cssJs from './css.js?raw';
import modulesJs from './modules.js?raw';
import mvJs from './mv.js?raw';
import outsideJs from './outside.js?raw';
import panelsJs from './panels.js?raw';
import physicsJs from './physics.js?raw';
import remoteJs from './remote.js?raw';
import thingsJs from './things.js?raw';
import writerJs from './writer.js?raw';
import {
  APP_TABLES, ATTRIBUTE_NAME, FOG, LIGHT, MAT, MAT_COLORS, MAT_MAPS, MAT_NODES, MAT_NUMBERS, MAX_ANISOTROPY, MAX_ATTRIBUTES,
  MAX_DROP_IDS, MAX_ENV_OBJECTS, MAX_ITEMS, MAX_LOGS_A_SECOND, MAX_ONCE_WAITING, MAX_STATE_ATTRS, MAX_TEXT_CHARS, MAX_UNIFORM_COUNT, OBJ, SHADOW, TEX_CHANNELS, TICK, UNI_SIZE, WORLD_NUMBERS,
} from '../wire';

/** The tables of ../wire.ts as the worker is handed them: those of the scene, and those ./app.js reads. A pattern goes as its source. */
const WIRE = {
  ...APP_TABLES,
  ATTRIBUTE_NAME: ATTRIBUTE_NAME.source, FOG, LIGHT, MAT, MAT_COLORS, MAT_MAPS, MAT_NODES, MAT_NUMBERS, MAX_ANISOTROPY, MAX_ATTRIBUTES,
  MAX_DROP_IDS, MAX_ENV_OBJECTS, MAX_ITEMS, MAX_LOGS_A_SECOND, MAX_ONCE_WAITING, MAX_STATE_ATTRS, MAX_TEXT_CHARS, MAX_UNIFORM_COUNT, OBJ, SHADOW, TEX_CHANNELS, TICK, UNI_SIZE, WORLD_NUMBERS,
};

/**
 * The whole text of the sandbox worker with `kit` as its node kit: a classic script that defines
 * __mv_tsl as ../kit/tsl.js does. A classic worker script, to be started from a blob: URL.
 */
export function assembleWorker(kit: string): string {
  const parts = { core: threeCore, kit, remote: remoteJs, app: appJs, things: thingsJs, mv: mvJs, css: cssJs, panels: panelsJs, physics: physicsJs, writer: writerJs, modules: modulesJs, outside: outsideJs };
  return `(${bootJs}\n)(${JSON.stringify(parts)}, ${JSON.stringify(WIRE)});\n`;
}

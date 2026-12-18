// The test page of a program's physics behind the wall (physics.mjs drives it). It runs the program that
// physics.mjs hands it as `window.mvPhysics` through the real sandbox, gate and mirror
// (mv-engine/sandbox/program), as the world's page runs a block's program, and lets the test step the
// visitor in and out and read what the page is given of the interior: what is solid to people
// (`solids`, `solidsVersion`) and the pushes of its visitor (`pushed`). It draws a picture of 64 by 64
// pixels a frame, with WebGL 2 under `?webgl`.

import * as THREE from 'three/webgpu';
import { sandboxedProgram } from 'mv-engine/sandbox/program';
import type { Interior, InteriorHost } from 'mv-engine/systems/ClientInteriors';

type Vec = [number, number, number];
/** What the page keeps of each solid, as it hands it to the test. */
interface SolidSeen { id: number; name: string; belt: Vec | null; y: number; instanced: boolean }

const query = new URLSearchParams(location.search);
const given = (window as unknown as { mvPhysics: { files: [string, string][]; size: Vec } }).mvPhysics;

const renderer = new THREE.WebGPURenderer({ forceWebGL: query.has('webgl'), antialias: false });
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.setSize(64, 64);
document.body.appendChild(renderer.domElement);
await renderer.init();

const camera = new THREE.PerspectiveCamera(60, 1, 0.05, 500);
camera.position.set(0, 1.6, 3);
const eye = new THREE.Object3D();
eye.position.copy(camera.position);
const feet = new THREE.Vector3(0, 0, 3);
const host: InteriorHost = { renderer, camera, eye, feet, report() {} };

const encoder = new TextEncoder();
const files = { main: 'main.js', files: given.files.map(([path, text]): [string, Uint8Array] => [path, encoder.encode(text)]) };
const started = performance.now();
const program = sandboxedProgram(
  { files, name: new Uint8Array(32), host: 'c0'.repeat(32), owner: 'd0'.repeat(32), size: given.size },
  { outside: false, onOutside() {}, hooks: { sends() {}, share() {}, acts() {} } },
);

let state: 'starting' | 'ready' | 'entered' | 'failed' = 'starting';
let failed = '';
let readyMs = 0;
let interior: Interior | undefined;
/** Everything `pushed()` gave while the visitor was inside, in the order it came. */
const pushes: Vec[] = [];
program.create(host).then(
  (made) => {
    interior = made;
    readyMs = performance.now() - started;
    state = 'ready';
  },
  (error: unknown) => {
    failed = String(error);
    state = 'failed';
  },
);

let last = performance.now();
const loop = async (): Promise<void> => {
  const now = performance.now();
  const delta = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (interior && state === 'entered') {
    try {
      interior.update(now / 1000, delta);
      const push = interior.pushed();
      if (push) pushes.push(push);
      await interior.render();
    } catch (error) {
      failed = String(error);
      state = 'failed';
    }
  }
  requestAnimationFrame(() => void loop());
};
requestAnimationFrame(() => void loop());

Object.assign(window, {
  t: {
    get state() {
      return state;
    },
    get failed() {
      return failed;
    },
    get readyMs() {
      return readyMs;
    },
    enter(): void {
      if (!interior || state !== 'ready') return;
      interior.enter();
      state = 'entered';
    },
    leave(): void {
      if (!interior || state !== 'entered') return;
      interior.leave();
      state = 'ready';
    },
    /** The interior's solids now, with where each stands in the page's own copy. */
    solids(): SolidSeen[] {
      if (!interior) return [];
      return [...interior.solids].map(([id, { object, belt }]) => {
        object.updateWorldMatrix(true, false);
        return { id, name: object.name, belt: belt && ([...belt] as Vec), y: new THREE.Vector3().setFromMatrixPosition(object.matrixWorld).y, instanced: (object as THREE.InstancedMesh).isInstancedMesh === true };
      });
    },
    get solidsVersion() {
      return interior ? interior.solidsVersion : -1;
    },
    /** The pushes the page took while the visitor was inside, and whether one waits while outside. */
    pushes: (): Vec[] => pushes.slice(),
    pushedOutside: (): [number, number, number] | null => (interior && state !== 'entered' ? interior.pushed() : null),
    /** Every object the page mirrors, by its name, and whether each is drawn. */
    names(): string[] {
      const seen: string[] = [];
      interior?.scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) seen.push(o.name); });
      return seen;
    },
  },
});

import * as THREE from 'three/webgpu';
import { screenUV, texture, vec4 } from 'three/tsl';
import { CSS3DObject, CSS3DRenderer } from 'three/addons/renderers/CSS3DRenderer.js';
import type { World } from '../World';
import { identityTint } from '../extras/world/tint';
import { ControlPriorities } from '../extras/world/ControlPriorities';
import type { ControlBinding } from '../systems/ClientControls';

const BLACK = new THREE.Color(0);

// The face and the hand share a physical pose. Project native controls onto the face so
// focus, text scaling, tap targets and range inputs keep their browser behaviour.
export class HeldTablet {
  readonly claim: ControlBinding;
  readonly wrist = { position: new THREE.Vector3(), rotation: new THREE.Quaternion() };
  readonly #project = new CSS3DRenderer();
  readonly #scene = new THREE.Scene();
  readonly #face: CSS3DObject;
  readonly #grip = new THREE.Group();
  readonly #angles = new THREE.Euler(0, 0, 0, 'YXZ');
  readonly #dust = particles();
  // A block's inside ends in a pass of its own straight to the canvas, and the street in a multisampled
  // buffer that keeps the last street. Drawn into that buffer, the hand would bring the old street back
  // over the inside. There it is drawn by itself first and then added to the canvas by a pass like the inside's.
  readonly #apart = new THREE.RenderTarget(1, 1, { depthBuffer: false, samples: 4 });
  readonly #over = new THREE.QuadMesh(new THREE.NodeMaterial());
  readonly #still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  readonly #size = new THREE.Vector2();
  #raised = 0;

  constructor(readonly world: World, readonly dialog: HTMLDialogElement, face: HTMLElement) {
    this.claim = world.controls.bind({ priority: ControlPriorities.TABLET });
    this.#face = new CSS3DObject(face);
    this.#scene.add(this.#face, this.#grip);
    this.#grip.add(this.#dust);
    const { material } = this.#over;
    Object.assign(material, { transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, fog: false });
    (material as THREE.NodeMaterial).fragmentNode = vec4(texture(this.#apart.texture, screenUV).rgb, 1);
    dialog.appendChild(this.#project.domElement);
    this.#project.domElement.appendChild(face);
  }

  raise(): void {
    const { controls, entities: { player }, network } = this.world;
    controls.setTablet(true);
    player.grip = this.wrist;
    this.claim.camera.write = true;
    this.#raised = performance.now();
    this.#dust.material.color.setHex(identityTint(network.identity ?? '00'), THREE.LinearSRGBColorSpace);
    this.dialog.showModal();
    this.aim();
    this.draw();
  }

  lower(): void {
    this.claim.camera.write = false;
    this.world.entities.player.grip = undefined;
    this.dialog.close();
    this.world.controls.setTablet(false);
  }

  // The tablet takes the view down to eye level. It never changes the player's
  // pitch or preferred zoom. ClientControls eases back to those when it loses the claim.
  aim(): void {
    const { graphics: { camera, rig }, entities: { player } } = this.world;
    const claim = this.claim.camera;
    claim.position.copy(rig.position);
    claim.position.y += camera.position.y;
    claim.quaternion.setFromEuler(this.#angles.set(-.22, player.body.yaw, 0));
    claim.fov = camera.fov;
    const w = this.#face.element.offsetWidth, h = this.#face.element.offsetHeight;
    const reach = .37;
    const scale = 2 * reach * Math.tan(claim.fov * Math.PI / 360) / innerHeight;
    this.wrist.position.set(w * scale * .48, -h * scale * .49, -reach)
      .applyQuaternion(claim.quaternion).add(claim.position);
    this.wrist.rotation.copy(claim.quaternion);
  }

  draw(): void {
    const { view, renderer, covered } = this.world.graphics;
    const face = this.#face;
    const w = face.element.offsetWidth, h = face.element.offsetHeight;
    const { width, height } = this.#project.getSize();
    if (width !== innerWidth || height !== innerHeight) this.#project.setSize(innerWidth, innerHeight);
    const lift = this.#still ? 0 : Math.max(0, 1 - (performance.now() - this.#raised) / 320) ** 3;
    const reach = .37;
    const scale = 2 * reach * Math.tan(view.fov * Math.PI / 360) / innerHeight;
    // Raise with the right hand as the camera comes in. The grip stays on the
    // lower right corner, including while rotating a phone.
    face.position.set(.08 * lift, -.36 * lift, -reach).applyQuaternion(view.quaternion).add(view.position);
    face.quaternion.copy(view.quaternion);
    face.rotateX(-.32 * lift);
    face.rotateY(-.16 * lift);
    face.scale.setScalar(scale);
    face.updateMatrixWorld();
    this.#grip.position.set(w / 2 - 7, -h / 2 + 7, 0).applyMatrix4(face.matrixWorld);
    this.#grip.quaternion.copy(face.quaternion);
    this.#grip.scale.setScalar(scale * Math.min(1, w / 560));
    this.#project.render(this.#scene, view);

    // This pass belongs to the visitor, even when an interior drew the world.
    const clear = renderer.autoClear;
    renderer.autoClear = false;
    this.#scene.background = covered ? BLACK : null;
    try {
      if (covered) {
        const { x, y } = renderer.getDrawingBufferSize(this.#size);
        this.#apart.setSize(x, y);
        renderer.setRenderTarget(this.#apart);
      }
      renderer.render(this.#scene, view);
      renderer.setRenderTarget(null);
      if (covered) this.#over.render(renderer);
    } finally {
      renderer.setRenderTarget(null);
      renderer.autoClear = clear;
    }
  }

  destroy(): void {
    this.#dust.geometry.dispose();
    this.#dust.material.dispose();
    this.#apart.dispose();
    (this.#over.material as THREE.NodeMaterial).dispose();
  }
}

// A particle palm wrapping around the corner, tapering back into the wrist.
function particles() {
  const material = new THREE.MeshBasicMaterial({
    transparent: true, opacity: .78, blending: THREE.AdditiveBlending,
    depthTest: false, depthWrite: false, fog: false, toneMapped: false,
  });
  const dust = new THREE.InstancedMesh(new THREE.PlaneGeometry(), material, 1500);
  const point = new THREE.Matrix4();
  for (let i = 0; i < dust.count; ++i) {
    const t = Math.random(), a = t * 1.95 - .2;
    const r = 43 + (Math.random() + Math.random() - 1) * 32;
    const size = .65 + Math.random() ** 3 * 2.3;
    point.makeScale(size, size, size);
    point.setPosition(-20 + Math.sin(a) * r, 20 - Math.cos(a) * r, -5 - Math.random() * 18);
    dust.setMatrixAt(i, point);
  }
  return dust;
}

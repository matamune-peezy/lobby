import * as THREE from 'three/webgpu';

// Two visit-local targets. Only the checked surface operations can allocate one.
// A target holds RGBA8 and depth32, at most 32 MiB per slot.
export function createPasses(renderer: THREE.WebGPURenderer, scene: THREE.Scene, eye: THREE.PerspectiveCamera) {
  const size = new THREE.Vector2();
  const depthOnly = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, colorWrite: false });
  const slots = new Map<number, {
    key: string; camera: THREE.Camera; target: THREE.RenderTarget;
    depth: boolean; fit: boolean; include: boolean; once: boolean; drawn: boolean;
  }>();
  function texture(depth: boolean, settings: readonly number[]) {
    const [slot, side, span, x, y, z, near, far, include, once] = settings;
    const key = JSON.stringify([depth, settings]);
    let pass = slots.get(slot);
    if (!pass) {
      const n = side || 1;
      const map = new THREE.DepthTexture(n, n, THREE.FloatType);
      const target = new THREE.RenderTarget(n, n, { depthTexture: map });
      const camera = span ? new THREE.OrthographicCamera(-span/2, span/2, span/2, -span/2, near, far) : eye;
      if (span) {
        camera.position.set(x, y, z);
        camera.lookAt(0, 0, 0);
      }
      pass = { key, camera, target, depth, fit: !side, include: include === 1, once: once === 1, drawn: false };
      slots.set(slot, pass);
    }
    if (key !== pass.key) throw new Error(`conflicting settings for pass ${slot}`);
    return depth ? pass.target.depthTexture! : pass.target.texture;
  }
  function draw() {
    if (!slots.size) return;
    const previous = renderer.getRenderTarget(), override = scene.overrideMaterial;
    const background = scene.background, bgNode = scene.backgroundNode;
    const shadows = renderer.shadowMap.enabled;
    renderer.getDrawingBufferSize(size);
    try {
      renderer.shadowMap.enabled = false;
      scene.background = null;
      scene.backgroundNode = null;
      for (const slot of [1, 2]) {
        const pass = slots.get(slot);
        if (!pass || (pass.once && pass.drawn)) continue;
        const { target, camera, depth, fit, include } = pass;
        if (fit) {
          const scale = Math.min(1, 2048 / Math.max(size.x, size.y));
          target.setSize(Math.max(1, Math.round(size.x * scale)), Math.max(1, Math.round(size.y * scale)));
        }
        const mask = camera.layers.mask;
        const lights: [THREE.Object3D, number][] = [];
        const hidden: THREE.Object3D[] = [];
        try {
          camera.layers.set(slot);
          if (include) camera.layers.enable(0);
          scene.overrideMaterial = depth ? depthOnly : null;
          if (!depth) scene.traverseVisible(o => {
            // Keep the main lights for colour without also drawing the main meshes.
            if ((o as THREE.Light).isLight && o.layers.isEnabled(0) && !include) {
              lights.push([o, o.layers.mask]);
              o.layers.enable(slot);
              return;
            }
            if (!camera.layers.test(o.layers)) return;
            const material = (o as THREE.Mesh).material;
            if (material && !Array.isArray(material) && material.userData.lastRead >= slot) {
              hidden.push(o);
              o.visible = false;
            }
          });
          renderer.setRenderTarget(target);
          renderer.clear();
          renderer.render(scene, camera);
          pass.drawn = true;
        } finally {
          camera.layers.mask = mask;
          for (const [light, original] of lights) light.layers.mask = original;
          for (const o of hidden) o.visible = true;
        }
      }
    } finally {
      renderer.setRenderTarget(previous);
      renderer.shadowMap.enabled = shadows;
      scene.overrideMaterial = override;
      scene.background = background;
      scene.backgroundNode = bgNode;
    }
  }
  return { texture, draw, dispose() {
    for (const {target} of slots.values()) target.dispose();
    slots.clear();
    depthOnly.dispose();
  } };
}

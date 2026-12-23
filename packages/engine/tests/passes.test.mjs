import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const THREE = await import('three/webgpu');
const { createPasses } = await import('../sandbox/passes.ts');

test('ordered passes exclude feedback, share the target, restore on error and dispose on leave', () => {
  const scene = new THREE.Scene(), eye = new THREE.PerspectiveCamera();
  const back = scene.background = new THREE.Color('red');
  const obj = new THREE.Mesh();
  obj.layers.set(1);
  obj.material.userData.lastRead = 1;
  const light = new THREE.AmbientLight();
  scene.add(obj, light);
  const seen = [];
  let active = null, fail = false, disposed = 0;
  const renderer = {
    shadowMap: {enabled:true},
    getRenderTarget: () => active,
    setRenderTarget: t => { active = t; },
    getDrawingBufferSize: v => v.set(3200,1600),
    clear() {},
    render(s, cam) {
      if (!s.overrideMaterial) assert.ok(cam.layers.test(light.layers));
      seen.push([cam.layers.mask,active.width,active.height,s.overrideMaterial?.colorWrite,obj.visible]);
      if (fail) throw new Error('test failure');
    },
  };
  const passes = createPasses(renderer, scene, eye);
  passes.draw();
  assert.equal(seen.length,0);
  const projection = [2,1024,12,1,1,1,.1,80,1,1];
  const depth = passes.texture(true,projection);
  assert.ok(depth.isDepthTexture);
  assert.equal(passes.texture(true,projection),depth);
  assert.throws(() => passes.texture(false,projection), /conflicting/);
  const view = passes.texture(false,[1,0,0,0,0,1,.1,80,0,0]);
  view.renderTarget.addEventListener('dispose', () => disposed++);
  passes.draw();
  assert.equal(light.layers.mask,1);
  assert.deepEqual(seen,[[2,2048,1024,undefined,false],[5,1024,1024,false,true]]);
  passes.draw();
  assert.equal(seen.length,3); // The fixed orthographic view was drawn once.
  fail = true;
  assert.throws(passes.draw,/test failure/);
  assert.equal(light.layers.mask,1);
  assert.equal(eye.layers.mask,1);
  assert.equal(active,null);
  assert.equal(obj.visible,true);
  assert.equal(renderer.shadowMap.enabled,true);
  assert.equal(scene.background,back);
  assert.equal(scene.overrideMaterial,null);
  const before = disposed;
  passes.dispose();
  assert.equal(disposed,before+1);
});

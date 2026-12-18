import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import init, { place } from 'mv-engine/wasm/mv_mesh_web.js';
import { district, overview } from './facadeDistrict.js';
import { prepare } from './facadeDraw.js';

const $ = selector => document.querySelector(selector);
const status = $('#status');
main().catch(error => {
  status.textContent = 'Preview unavailable · ' + error.message;
  console.error(error);
});

async function main() {
  const renderer = new T.WebGPURenderer({antialias:true,forceWebGL:location.search.includes('webgl')});
  renderer.outputColorSpace = T.LinearSRGBColorSpace;
  await Promise.all([init(),renderer.init()]);
  document.body.appendChild(renderer.domElement);
  const backend = renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL';
  const showcase = new URLSearchParams(location.search).has('blocks');
  const plots = showcase ? await examples() : district();
  if (showcase) {
    $('#switch').href = '?';
    $('#switch').textContent = '1,000 plots';
    for (const [name,label] of Object.entries({ Skyline:'Prev', Street:'Next', Roof:'Roof' })) {
      $('[data-view="'+name+'"]').textContent = label;
    }
  }
  let selected = -1;
  const caption = () => (selected < 0 ? plots.length.toLocaleString()+' plots' : plots[selected].name) + ' · ' + backend;
  function angle(name) {
    if (name === 'All') {
      selected = -1;
      const span = Math.max(1,1.58/camera.aspect);
      return [[10,51*span,91*span],[0,5,0]];
    }
    if (name === 'Skyline') selected = (selected<0 ? plots.length : selected)-1;
    if (name === 'Street') selected = (selected+1)%plots.length;
    if (selected < 0) selected = 0;
    const {x,z,size:[w,h,d]} = plots[selected];
    const range = Math.max(h*1.36,1.35*w,1.16*d,1.62*w/camera.aspect);
    const offset = name === 'Roof' ? [.3,1.18,.53] : selected === 0 ? [-.51,.27,.91] : selected === 1 ? [.08,.09,.96] : selected === 7 ? [.36,.41,-1] : [.41,.35,1];
    return [[x+offset[0]*range,h*.36+offset[1]*range,z+offset[2]*range],[x,h*.36,z]];
  }
  const stage = prepare(plots);
  const city = stage.geometry.stats;
  const camera = new T.PerspectiveCamera(59,1,.15,10000);
  camera.coordinateSystem = renderer.coordinateSystem;
  const controls = new OrbitControls(camera,renderer.domElement);
  controls.maxPolarAngle = Math.PI*.56;
  controls.maxDistance = 8500;
  controls.minDistance = 4;
  controls.screenSpacePanning = false;
  const presets = {
    Skyline: [[56,38,65],[-16,24,-122]],
    Street: [[-3,2.1,-12],[0,11,-60]],
    Roof: [[0,39,-9],[-32,20,-32]],
  };
  let dirty = true, auto = true, test, active, drawn, fitted = true;
  const buttons = document.querySelectorAll('[data-view]');
  function view(name) {
    fitted = name === 'All';
    const [eye,target] = showcase ? angle(name) : fitted ? overview(camera.aspect,camera.fov) : presets[name];
    status.textContent = caption();
    camera.position.fromArray(eye);
    controls.target.fromArray(target);
    controls.update();
    for (const b of buttons) b.setAttribute('aria-pressed',b.dataset.view === name);
    dirty = true;
  }
  controls.addEventListener('start',() => { fitted = false; });
  for (const button of buttons) button.onclick = () => view(button.dataset.view);
  controls.addEventListener('change',() => { dirty = true; });
  let down;
  renderer.domElement.addEventListener('pointerdown',e => { down = [e.clientX,e.clientY]; });
  renderer.domElement.addEventListener('pointerup',e => {
    if (test || !down || Math.hypot(e.clientX-down[0],e.clientY-down[1]) > 4) return;
    const caster = new T.Raycaster();
    caster.setFromCamera(new T.Vector2(2*e.clientX/innerWidth-1,1-2*e.clientY/innerHeight),camera);
    const hit = stage.raycast(caster.ray);
    status.textContent = hit ? 'Plot '+hit.host+' · Part '+(hit.instance+1) : plots.length.toLocaleString()+' plots · '+backend;
  });
  const keys = new Set();
  addEventListener('keydown',e => keys.add(e.code));
  addEventListener('keyup',e => keys.delete(e.code));
  addEventListener('blur',() => keys.clear());
  const forward = new T.Vector3(), right = new T.Vector3();
  function move(dt) {
    const x = keys.has('KeyD') - keys.has('KeyA'), z = keys.has('KeyW') - keys.has('KeyS');
    if (!x && !z) return;
    fitted = false;
    camera.getWorldDirection(forward).setY(0).normalize();
    right.crossVectors(forward,camera.up);
    const step = (keys.has('ShiftLeft') ? 52 : 12)*dt;
    camera.position.addScaledVector(forward,z*step).addScaledVector(right,x*step);
    controls.target.addScaledVector(forward,z*step).addScaledVector(right,x*step);
    dirty = true;
  }

  function mode(next) {
    auto = next;
    $('#mode').textContent = 'Detail · ' + (auto ? 'Auto' : 'Full');
    dirty = true;
  }
  function lock(value) {
    controls.enabled = !value;
    for (const b of document.querySelectorAll('nav button,#mode')) b.disabled = value;
    $('#compare').textContent = value ? 'Testing…' : 'Compare';
    if (!value) status.textContent = caption();
  }
  lock(false);
  $('#mode').onclick = () => mode(!auto);
  const result = $('section');
  $('#close').onclick = () => { result.hidden = true; $('#compare').focus(); };
  $('#compare').onclick = () => {
    result.hidden = true;
    test = { original:auto, warm:15, times:[], rows:[] };
    lock(true);
    mode(false);
  };
  function cancel() {
    if (test) {
      mode(test.original);
      test = undefined;
      lock(false);
    }
    result.hidden = true;
  }
  document.addEventListener('visibilitychange',cancel);
  addEventListener('keydown',e => { if (e.key === 'Escape') cancel(); });
  function resize() {
    cancel();
    renderer.setPixelRatio(Math.min(devicePixelRatio,2));
    renderer.setSize(innerWidth,innerHeight);
    camera.aspect = innerWidth/innerHeight;
    camera.updateProjectionMatrix();
    if (fitted) view("All");
    dirty = true;
  }
  addEventListener('resize',resize);
  resize();
  const frames = 90;
  function sample(delta) {
    if (test.warm > 0) {
      status.textContent = auto ? '2 / 2 · Adaptive detail' : '1 / 2 · Full detail';
      test.warm--;
      return;
    }
    test.times.push(delta);
    if (test.times.length < frames) return;
    const times = test.times.sort((a,b) => a-b);
    const {drawCalls,triangles} = renderer.info.render;
    const avg = times.reduce((a,b) => a+b)/frames;
    test.rows.push([avg.toFixed(2)+' ms', times[Math.ceil(frames*.95)-1].toFixed(2)+' ms',
      (1000/avg).toFixed(1), drawn.toLocaleString(), drawCalls, Math.round(triangles).toLocaleString(), Math.round(active/1024)+' KiB', Math.round(city.allocated/1024)+' KiB']);
    if (!auto) {
      mode(true);
      test.warm = 15;
      test.times = [];
      return;
    }
    const body = $('tbody');
    body.replaceChildren();
    ['Mean frame','95th percentile','FPS','Buildings drawn','Draw calls','Triangles','Active buffers','Reserved buffers'].forEach((label,i) => {
      const row = body.insertRow();
      for (const text of [label,test.rows[0][i],test.rows[1][i]]) row.insertCell().textContent = text;
    });
    const {width,height} = renderer.domElement;
    $('#details').textContent = backend+' · '+width+' × '+height+' · '+frames+' frames each. Estimated geometry and instance buffers. Excludes JS memory, sky and render targets.';
    cancel();
    result.hidden = false;
    $('#close').focus();
  }
  let last = 0;
  renderer.setAnimationLoop(time => {
    const delta = time-last;
    last = time;
    if (!test) move(Math.min(.08,delta*.001));
    if (!dirty && !test) return;
    if (camera.position.y < 1.6) {
      camera.position.y = 1.6;
      camera.lookAt(controls.target);
    }
    if (dirty || test) {
      dirty = stage.prepare(camera,innerHeight,test ? Infinity : Math.min(60,delta)/1000,auto);
      active = city.active;
      drawn = city.drawn;
    }
    renderer.info.reset();
    renderer.render(stage.scene,camera);
    if (test) sample(delta);
  });
}

// The exporter runs only our own eight local folders. This page receives
// inert records and checks them as a visitor would before displaying them.
async function examples() {
  const response = await fetch('./blocks.json');
  if (!response.ok) throw Error('Generate blocks.json with export-district.mjs');
  return (await response.json()).map(({name,size,vertices,triangles,records},i) => {
    const checked = place(vertices,triangles,Uint8Array.from(records),Uint16Array.from(size));
    try {
      if (!checked.ok) throw Error(name+' · '+checked.message);
      const buffer = checked.take().buffer;
      return { name,size,x:(i%4-1.5)*30,z:i<4 ? -20 : 20,placed:{vertices,triangles,buffer} };
    } finally { checked.free(); }
  });
}

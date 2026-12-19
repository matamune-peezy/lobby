import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as T from 'three/webgpu';
import './resolve-ts.mjs';

const { ClientStage } = await import('../systems/ClientStage.ts');
const { ClientOutsides } = await import('../systems/ClientOutsides.ts');
const { StageGeometry } = await import('../extras/block/ClientStageGeometry.ts');
const { Exterior } = await import('../entities/Exterior.ts');
const point = (x,y,z) => new T.Vector3(x,y,z);
const box = (x = 0, y = 1, z = 0, side = 2) => ({kind:0,finish:0,colour:0x123456,values:[x,y,z,side,side,side]});
const ray = (x=0,y=1) => new T.Ray(point(x,y,0),point(0,0,-1));
const site = (x=0,z=-6) => ({min:{x:x-2,z:z-2},size:{x:4,y:4,z:4}});
const coverage = {start:0,end:1};

function page() {
  const view = new T.PerspectiveCamera(60,1,.05,2000);
  view.position.y = 1;
  const world = {graphics:{view,rig:new T.Group()},entities:{blocks:new Map()}};
  const stage = world.stage = new ClientStage(world);
  stage.geometry = new StageGeometry(stage,new T.MeshBasicMaterial());
  const outsides = world.outsides = new ClientOutsides(world);
  return {world,stage,geometry:stage.geometry,outsides,view};
}

test('a batch has individual bounds and picks follow the host after movement, reuse and removal', () => {
  const {stage,geometry,view} = page();
  const clip = new T.Box3(point(-20,0,-20),point(20,4,0));
  const a = geometry.instance('one',9,box(),point(0,0,-5),clip,true,coverage);
  const b = geometry.instance('two',12,box(),point(0,0,-8),clip,true,coverage);
  view.updateMatrixWorld();
  geometry.update(view,false);
  assert.equal(stage.scene.children.length,1);
  assert.equal(stage.scene.children[0].count,2);
  assert.deepEqual(stage.raycast(ray()),{host:'one',instance:9,distance:4,point:point(0,1,-4)});
  assert.equal(stage.raycast(ray(),5).host,'two');
  assert.equal(stage.raycast(ray(),0,3.99),undefined);
  a.move(point(10,0,-5),clip);
  geometry.update(view,false);
  assert.equal(stage.scene.children[0].count,1);
  assert.equal(stage.raycast(ray()).instance,12);
  assert.equal(stage.raycast(ray(10)).instance,9);
  a.remove();
  a.remove();
  b.remove();
  geometry.update(view,false);
  assert.equal(geometry.size,0);
  assert.equal(stage.scene.children.length,0);
  assert.equal(geometry.stats.allocated,0);
  assert.equal(stage.raycast(ray()),undefined);
});

test('the same box clips instance pixels and exact hits, including rays inside the broad phase', () => {
  const {stage,geometry,view} = page();
  const clip = new T.Box3(point(-.5,0,-8),point(.5,4,-5));
  const handle = geometry.instance('clipped',7,box(),point(0,0,-5),clip,true,coverage);
  view.updateMatrixWorld();
  geometry.update(view,false);
  const attrs = stage.scene.children[0].geometry.attributes;
  assert.deepEqual([...attrs.blockHigh.array],[.5,4,-5,1]);
  // The nearest front face is at -4, nearer than the box permits.
  assert.equal(stage.raycast(ray()),undefined);
  const wider = clip.clone();
  wider.max.z = -4;
  handle.move(point(0,0,-5),wider);
  assert.equal(stage.raycast(ray()).distance,4);
  assert.equal(stage.raycast(ray(.6)),undefined);
  handle.move(point(30,0,-5),wider);
  assert.equal(geometry.size,0);
  handle.move(point(0,0,-5),wider);
  assert.equal(geometry.size,1);
  geometry.instance('round',8,{...box(),kind:3,values:[0,1,0,1,1,1]},point(3,0,-5),
    new T.Box3(point(2,0,-6),point(4,2,-4)),true,coverage);
  assert.equal(stage.raycast(ray(3.95,1.95)),undefined);
});

test('a preview needs neither a visit nor a block and yields to local claim bounds', () => {
  const {world,stage,outsides,view} = page();
  globalThis.window = {innerHeight:720,matchMedia:()=>({matches:false})};
  stage.init();
  outsides.preview('host',site(),[box()],[box(1),box(-1)]);
  assert.equal(stage.geometry.size,0);
  stage.postLateUpdate(1/60);
  assert.equal(stage.geometry.size,2);
  assert.equal(stage.raycast(ray(-1)).instance,1);
  world.entities.blocks.set('host',{...site(12),owner:'owner'});
  outsides.placed('host');
  stage.postLateUpdate(1/60);
  assert.equal(stage.raycast(ray(-1)),undefined);
  assert.equal(stage.geometry.stats.drawn,0);
  assert.equal(stage.raycast(ray(11)).host,'host');
  view.position.x = 12;
  stage.postLateUpdate(1/60);
  assert.equal(stage.geometry.stats.drawn,1);
  world.entities.blocks.delete('host');
  outsides.placed('host');
  stage.postLateUpdate(1/60);
  assert.equal(stage.raycast(ray(-1)).instance,1);
  outsides.withdraw('host');
  stage.postLateUpdate(1/60);
  assert.equal(stage.geometry.size,0);
  assert.equal(stage.geometry.stats.allocated,0);
  assert.equal(outsides.list().length,0);
});

test('a fade has complementary coverage, reverses in flight and releases inactive instances', () => {
  const {world,geometry,stage,view} = page();
  const exterior = new Exterior(world,'tower');
  exterior.place(site());
  for (const level of [0,1,2]) exterior.shapes(level,[box()]);
  const choose = (pixels,delta) => {
    view.updateMatrixWorld();
    geometry.update(view,exterior.choose(pixels,delta,true));
  };
  choose(36,.016);
  assert.equal(geometry.size,1);
  choose(290,.095);
  assert.equal(geometry.size,2);
  const attrs = stage.scene.children[0].geometry.attributes;
  assert.deepEqual([attrs.blockLow.getW(0),attrs.blockHigh.getW(0),attrs.blockLow.getW(1),attrs.blockHigh.getW(1)],[0,.5,.5,1]);
  choose(100,.048);
  assert.equal(geometry.size,3);
  choose(72,.19);
  assert.equal(exterior.level,1);
  assert.equal(geometry.size,1);
  choose(68,.19);
  choose(80,.19);
  assert.equal(exterior.level,0);
  assert.equal(geometry.size,1);
  exterior.destroy();
  geometry.update(view,false);
  assert.equal(stage.scene.children.length,0);
});

function placed() {
  const buffer = new ArrayBuffer(18);
  new Int16Array(buffer,6).set([0,256,0,512,512,512]);
  return {vertices:24,triangles:12,buffer};
}

test('a checked visit survives departure but not reassignment, resizing or delisting', () => {
  const {stage,world,view,outsides} = page();
  for (const reason of ['owner','size','unlist']) {
    const block = {...site(),owner:'first'};
    world.entities.blocks.set('host',block);
    outsides.set('host',placed());
    outsides.release('host');
    outsides.prepare(view,720,1);
    assert.equal(outsides.level('host'),2);
    assert.equal(outsides.hasNodeDetail('host'),false);
    assert.equal(stage.raycast(ray()).distance,5);
    if (reason === 'owner') block.owner = 'other';
    if (reason === 'size') block.size = {...block.size,x:3};
    if (reason === 'unlist') world.entities.blocks.delete('host');
    outsides.placed('host');
    assert.equal(outsides.of('host'),undefined);
    assert.equal(stage.raycast(ray()),undefined);
  }
});

test('ended visits evict farthest first regardless of insertion order, leaving live visits alone', () => {
  const {world,view,outsides} = page();
  for (let i=129; i>=0; i--) {
    const host = String(i);
    world.entities.blocks.set(host,{...site(0,-6-i*5),owner:host});
    outsides.set(host,placed());
    if (i !== 129) outsides.release(host);
  }
  outsides.prepare(view,720,1);
  assert.equal(outsides.list().length,129);
  assert.equal(outsides.of('128'),undefined);
  assert.ok(outsides.of('129') && outsides.of('0'));
});

test('a wide low exterior resolves up close, including under a moving camera rig', () => {
  const {world,geometry,view,outsides} = page();
  const rig = new T.Group();
  rig.add(view);
  const plot = { min:{x:-12,z:-12}, size:{x:24,y:3,z:24} };
  world.entities.blocks.set('pavilion',plot);
  outsides.preview('pavilion',plot,[box()],[box(),box(1)]);
  outsides.shapes('pavilion',[box(),box(1),box(-1)]);
  const move = (z,delta=1) => {
    rig.position.z = z;
    outsides.prepare(view,720,delta);
    return geometry.size;
  };
  assert.equal(move(300),1);
  assert.equal(move(132),2);
  assert.equal(move(42,.095),5);
  assert.equal(move(42,.095),3);
  assert.equal(move(300),1);
});

test('the preview fades into the checked drawing even if it arrives after the camera', () => {
  const {world,geometry,view,outsides} = page();
  const plot = site();
  outsides.preview('late',plot,[box()],[box()]);
  outsides.prepare(view,720,1);
  assert.equal(geometry.size,1);
  world.entities.blocks.set('late',plot);
  outsides.set('late',placed());
  outsides.prepare(view,720,.095);
  assert.equal(geometry.size,2);
  outsides.prepare(view,720,.1);
  assert.equal(geometry.size,1);
  outsides.gone('late');
  outsides.prepare(view,720,.01);
  assert.equal(geometry.size,1);
  outsides.withdraw('late');
  assert.equal(geometry.size,0);
});

test('the skyline follows local claims, clips range, and takes away only what is gone', async () => {
  const { EventEmitter } = await import('node:events');
  const { world, outsides, view, geometry } = page();
  const network = world.network = new EventEmitter();
  const subscriptions = [];
  network.watchSkyline = cells => subscriptions.push(cells);
  world.graphics = Object.assign(new EventEmitter(), world.graphics, { viewDistance: 2000 });
  world.entities = Object.assign(new EventEmitter(), world.entities);
  outsides.init({});
  outsides.start();
  network.emit('ready');
  const bounds = Int32Array.of(2, -1020, 4, 4, 4);
  const bytes = Uint8Array.of(0, 128, 255, 63, 0, 255);
  network.emit('facade', bounds, bytes);
  const other = Int32Array.of(2, -8, 4, 4, 4);
  network.emit('facade', other, bytes);
  outsides.prepare(view, 600, .25);
  assert.equal(geometry.size, 2);
  world.graphics.viewDistance = 768;
  world.graphics.emit('horizon');
  // A distance on its way somewhere is never asked for: the node hears of where it comes to rest.
  world.graphics.viewDistance = 1024;
  world.graphics.emit('horizon');
  world.graphics.viewDistance = 768;
  world.graphics.emit('horizon');
  outsides.prepare(view, 600, .25);
  assert.deepEqual(subscriptions, [32]);
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.deepEqual(subscriptions, [32, 12]);
  assert.equal(geometry.size, 1);
  world.entities.blocks.set('near', {...site(4), owner:'owner'});
  world.entities.emit('placed', 'near');
  assert.equal(outsides.list().length, 2);
  assert.ok(outsides.of('near'));
  network.emit('facade', bounds, new Uint8Array());
  assert.equal(outsides.list().length, 1);
  assert.ok(outsides.of('near'));
  world.entities.blocks.delete('near');
  world.entities.emit('placed', 'near');
  assert.equal(outsides.list().length, 1);
  assert.equal(outsides.of('near'), undefined);
  network.emit('facade', other, new Uint8Array());
  assert.equal(outsides.list().length, 0);
  assert.equal(geometry.size, 0);
});

test('a block that takes the place of another before the other is said to be gone leaves no building behind', async () => {
  const { EventEmitter } = await import('node:events');
  const { world, outsides } = page();
  const network = world.network = Object.assign(new EventEmitter(), { watchSkyline() {} });
  world.graphics = Object.assign(new EventEmitter(), world.graphics, { viewDistance: 2000 });
  world.entities = Object.assign(new EventEmitter(), world.entities);
  outsides.init({});
  outsides.start();
  const bounds = Int32Array.of(2, 2, 4, 4, 4);
  const place = (host, there) => {
    if (there) world.entities.blocks.set(host, { ...site(4, 4), owner: 'owner' });
    else world.entities.blocks.delete(host);
    world.entities.emit('placed', host);
  };
  place('one', true);
  network.emit('facade', bounds, Uint8Array.of(0, 128, 255, 63, 0, 255));
  assert.equal(outsides.list().length, 1);
  place('two', true);
  place('one', false);
  assert.equal(outsides.list().length, 1);
  assert.ok(outsides.of('two'));
  network.emit('facade', bounds, new Uint8Array());
  place('two', false);
  assert.equal(outsides.list().length, 0);
});

test('a block that moves while one of another size takes its place keeps its building', async () => {
  const { EventEmitter } = await import('node:events');
  const { world, outsides } = page();
  const network = world.network = Object.assign(new EventEmitter(), { watchSkyline() {} });
  world.graphics = Object.assign(new EventEmitter(), world.graphics, { viewDistance: 2000 });
  world.entities = Object.assign(new EventEmitter(), world.entities);
  outsides.init({});
  outsides.start();
  const bytes = Uint8Array.of(0, 128, 255, 63, 0, 255);
  const place = (host, block) => {
    world.entities.blocks.set(host, { ...block, owner: 'owner' });
    world.entities.emit('placed', host);
  };
  place('one', site(42, 4));
  network.emit('facade', Int32Array.of(40, 2, 4, 4, 4), bytes);
  place('two', { min: { x: 40, z: 2 }, size: { x: 8, y: 4, z: 8 } });
  place('one', site(12, 4));
  network.emit('facade', Int32Array.of(10, 2, 4, 4, 4), bytes);
  assert.ok(outsides.of('one'));
  network.emit('facade', Int32Array.of(40, 2, 8, 8, 4), bytes);
  assert.equal(outsides.list().length, 2);
  assert.ok(outsides.of('one') && outsides.of('two'));
});

test('the close drawing survives mixed record lengths and stays within both size limits', async () => {
  const { compressExterior, expandExterior, exteriorReport } = await import('../extras/block/ExteriorDetail.ts');
  const { deflateSync } = await import('node:zlib');
  const raw = Uint8Array.from([18,22,22,18,74].flatMap((size, kind) => {
    const record = Array.from({ length: size }, (_, i) => kind + i);
    record[5] = kind === 4 ? 16 : 0;
    return record;
  }));
  const { exterior: packed, compressedBytes } = await compressExterior(raw);
  assert.equal(compressedBytes, packed.length);
  assert.equal(exteriorReport(2048).refused, false);
  assert.equal(exteriorReport(2049).refused, true);
  assert.equal(exteriorReport(undefined), undefined);
  assert.equal(exteriorReport(0), undefined);
  assert.match(exteriorReport(2049).text, /at least 1 byte\./);
  assert.equal(exteriorReport(null).refused, true);
  assert.match(exteriorReport(null).text, /unavailable/);
  assert.deepEqual(await expandExterior(packed), raw);
  assert.deepEqual(await compressExterior(raw.slice(0, -1)), { compressedBytes: null });
  assert.deepEqual(await compressExterior(new Uint8Array(513 * 18)), { compressedBytes: null });
  const noisy = new Uint8Array(512 * 18);
  for (let i = 0; i < noisy.length; i += 18) crypto.getRandomValues(noisy.subarray(i + 6, i + 18));
  const over = await compressExterior(noisy);
  assert.ok(over.compressedBytes > 2048);
  assert.equal(over.exterior, undefined);
  await assert.rejects(expandExterior(new Uint8Array(2049)), /length/);
  await assert.rejects(expandExterior(deflateSync(new Uint8Array(512 * 74 + 3))), /Oversized/);
  await assert.rejects(expandExterior(deflateSync(Uint8Array.of(1, 0, 0, 0, 0, 0, 0, 0))), /length/);
  await assert.rejects(expandExterior(deflateSync(Uint8Array.of(1, 0, 4, 0, 0, 0, 0, 17))), /shape/);
});

test('a passive drawing fades back to the preview and releases its full layer', () => {
  const { world, geometry } = page();
  const exterior = new Exterior(world, 'passive');
  exterior.place(site());
  exterior.shapes(0, [box()]);
  exterior.shapes(2, [box(), box(1)]);
  exterior.closeDetail = true;
  exterior.choose(20, 1, true);
  assert.equal(geometry.size, 2);
  assert.equal(exterior.inCloseRange(54), true);
  exterior.closeDetail = false;
  exterior.choose(300, .095, true);
  assert.equal(geometry.size, 3);
  exterior.choose(300, .1, true);
  assert.equal(geometry.size, 1);
  assert.equal(exterior.hasFull, false);
  assert.equal(exterior.inCloseRange(51), false);
  assert.equal(exterior.inCloseRange(50), true);
});

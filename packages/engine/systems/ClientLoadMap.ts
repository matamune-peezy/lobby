// ?heatmap follows ordinary visits without initiating any. A stamp is the
// distance at the event, even if several events happen between pictures.
import * as T from 'three/webgpu';
import type { BlockInfo } from '../entities/Block';
import { CLOSE_DETAIL_M, KEEP_DETAIL_M } from '../entities/Exterior';
import { atDoor, distanceToBlock, DOORSTEP_M } from '../extras/block/Doorstep';
import { LOAD_COLORS, loadBands, type Band } from '../extras/block/LoadBands';
import { ray } from '../extras/world/boxes';
import { ControlPriorities } from '../extras/world/ControlPriorities';
import type { Visits } from './Network';
import { System } from './System';

const phases = {
  request: 'Visit request', manifest: 'Manifest', files: 'Files ready', build: 'Interior start', gpu: 'GPU compile', ready: 'Scene ready',
};
type Phase = keyof typeof phases;
interface Stamp { time: number; distance: number; x: number; z: number }
interface Trace {
  stamps: Partial<Record<Phase, Stamp>>;
  pipelines: number;
}

const field = (name: string) => document.getElementById('load-' + name)!;
function show(node: Element, text: string) {
  if (node.textContent !== text) node.textContent = text;
}

export class ClientLoadMap extends System {
  readonly #traces = new Map<string, Trace>();
  readonly #rows = new Map<Phase, HTMLElement[]>();
  readonly #bands = new T.Mesh(new T.BufferGeometry(), new T.MeshBasicMaterial({
    transparent: true, depthWrite: false, blending: T.AdditiveBlending, side: T.DoubleSide,
    vertexColors: true, fog: false, forceSinglePass: true,
  }));
  #last = '';
  #target?: string;
  #locked = false;
  #next = 0;
  #worst = 0;
  #since = 0;
  #lastFrame = 0;
  #frames = 0;
  #previous: Visits = new Map();

  init(): void {
    const { stage, controls } = this.world;
    this.#bands.visible = false;
    stage.add(this.#bands);
    const panel = field('map');
    panel.hidden = false;
    for (const name of ['Last visit', 'Wall gap', 'Elapsed']) {
      const label = document.createElement('small');
      label.textContent = name;
      field('events').append(label);
    }
    for (const phase of Object.keys(phases) as Phase[]) {
      const label = document.createElement('span');
      label.textContent = phases[phase];
      label.style.color = LOAD_COLORS[phase === 'files' || phase === 'manifest' ? 'request' : phase];
      const values = [document.createElement('span'), document.createElement('span')];
      field('events').append(label, ...values);
      this.#rows.set(phase, values);
    }
    controls.bind({
      priority: ControlPriorities.PLAYER,
      onKeyDown: (code, held) => {
        if (held) return false;
        if (code === 'KeyH') {
          panel.hidden = !panel.hidden;
          this.#bands.visible = false;
        } else if (code === 'KeyL' && this.#target && !panel.hidden) this.#locked = !this.#locked;
        else return false;
        this.#next = 0;
        return true;
      },
    });
  }

  start(): void {
    const { network, content, interiors } = this.world;
    network.on('visitsChanged', visits => this.#visits(visits));
    network.on('blockGone', host => this.#traces.delete(host));
    content.on('known', host => {
      const trace = this.#traces.get(host);
      if (trace?.stamps.files) this.#traces.delete(host);
      this.#mark(host, 'manifest');
    });
    content.on('complete', host => this.#mark(host, 'files'));
    interiors.on('building', host => this.#mark(host, 'build'));
    interiors.on('pipelines', (host, count) => this.#mark(host, 'gpu', count));
    interiors.on('built', host => this.#mark(host, 'ready'));
  }

  #visits(visits: Visits): void {
    for (const [host, status] of visits) {
      if (status === 'asking' && this.#previous.get(host) !== status) this.#mark(host, 'request');
    }
    this.#previous = visits;
  }

  #mark(host: string, phase: Phase, count = 0): void {
    const block = this.world.entities.blocks.get(host);
    if (!block) return;
    const prior = this.#traces.get(host);
    const trace: Trace = phase === 'request' || !prior ? { stamps: {}, pipelines: 0 } : prior;
    if (phase === 'build') {
      delete trace.stamps.gpu;
      delete trace.stamps.ready;
      trace.pipelines = 0;
    }
    trace.pipelines += count;
    if (phase !== 'gpu' || !trace.stamps.gpu) {
      const feet = this.world.graphics.rig.position;
      trace.stamps[phase] = { time: performance.now(), distance: distanceToBlock(block, feet), x: feet.x, z: feet.z };
    }
    this.#traces.set(host, trace);
    this.#next = 0;
  }

  postLateUpdate(): void {
    // Asking alone does not cause a visitsChanged event. Sample right after
    // ClientEntities sends the pose, before the node can grant the visit.
    this.#visits(this.world.network.visits());
    if (field('map').hidden || document.hidden) {
      this.#lastFrame = 0;
      return;
    }
    const now = performance.now();
    // Simulation delta is capped, so use the unbounded frame interval here.
    if (!this.#lastFrame) {
      this.#since = now;
      this.#frames = this.#worst = 0;
    } else {
      this.#worst = Math.max(this.#worst, now - this.#lastFrame);
      this.#frames++;
    }
    this.#lastFrame = now;
    if (now - this.#since > 1000) {
      show(field('frame'), Math.round(this.#frames * 1000 / (now - this.#since)) + ' fps · max ' + Math.round(this.#worst) + ' ms');
      this.#since = now;
      this.#frames = this.#worst = 0;
    }
    if (now < this.#next) return;
    this.#next = now + 65;
    const { entities, graphics, outsides } = this.world;
    const feet = graphics.rig.position;
    const eye = graphics.view.position;
    const facing = graphics.view.getWorldDirection(new T.Vector3());
    const nearby: BlockInfo[] = [];
    let best = Infinity;
    let target = this.#target && this.#locked ? entities.blocks.get(this.#target) : undefined;
    if (!target) this.#locked = false;
    for (const block of entities.blocks.values()) {
      const distance = distanceToBlock(block, feet);
      if (distance > 145 && block !== target) continue;
      nearby.push(block);
      if (this.#locked) continue;
      // Prefer a wall at the player's feet, then the first box under the centre of the view.
      const aim = ray(eye, facing, 145, block);
      // Down the middle of a street the ray misses everything. Favour a
      // building ahead with a published drawing over one behind the camera.
      const x = block.min.x + block.size.x / 2 - eye.x;
      const z = block.min.z + block.size.z / 2 - eye.z;
      const ahead = (x * facing.x + z * facing.z) / Math.max(.01, Math.hypot(x, z));
      const fallback = 200 + distance + 40 * (1 - ahead) + (outsides.hasNodeDetail(block.host) ? 0 : 24);
      const score = distance < 2 ? distance : aim === undefined ? fallback : 2 + aim;
      if (score < best) {
        target = block;
        best = score;
      }
    }
    this.#target = target?.host;
    const bands: Band[] = nearby.map(block => {
      const phase = this.world.auras.phase(block.host);
      const focus = block === target;
      const marks = focus ? this.#traces.get(block.host)?.stamps : undefined;
      return { min: block.min, size: block.size, focus, full: outsides.level(block.host) === 2,
        detail: focus && outsides.hasNodeDetail(block.host), phase, marks };
    });
    const key = JSON.stringify(bands);
    if (key !== this.#last) {
      this.#last = key;
      this.#bands.geometry.dispose();
      this.#bands.geometry = loadBands(bands);
      this.#map(bands);
    }
    this.#bands.visible = this.#bands.geometry.getAttribute('position').count > 0;
    field('sites').setAttribute('transform', 'translate(' + -feet.x + ' ' + -feet.z + ')');
    field('heading').setAttribute('transform', 'rotate(' + Math.atan2(facing.x, -facing.z) * 180 / Math.PI + ')');
    field('eye').setAttribute('cx', String(eye.x - feet.x));
    field('eye').setAttribute('cy', String(eye.z - feet.z));
    this.#describe(target);
  }

  #map(bands: Band[]): void {
    const sites = field('sites');
    sites.replaceChildren();
    for (const { min, size, full, focus, detail, phase } of bands) {
      const rect = (radius: number, stroke: string, fill: string) => {
        const box = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        const attrs = { x: min.x - radius, y: min.z - radius, width: size.x + 2 * radius,
          height: size.z + 2 * radius, rx: radius, stroke, fill };
        for (const [name, value] of Object.entries(attrs)) box.setAttribute(name, String(value));
        sites.append(box);
        return box;
      };
      if (detail) {
        rect(CLOSE_DETAIL_M, LOAD_COLORS.detail, '#39deff10');
        if (full) rect(KEEP_DETAIL_M, '#39deffaa', 'none').setAttribute('stroke-dasharray', '2 3');
      }
      rect(DOORSTEP_M, LOAD_COLORS[phase], full ? '#228da8' : '#344962');
      if (focus) rect(0, 'white', 'none');
    }
  }

  #describe(block?: BlockInfo): void {
    const { graphics, entities, interiors, outsides } = this.world;
    const feet = graphics.rig.position;
    const host = block?.host;
    const trace = host ? this.#traces.get(host) : undefined;
    const stamps = trace?.stamps;
    const start = stamps?.request ?? stamps?.manifest ?? stamps?.files ?? stamps?.build;
    for (const [phase, [gap, time]] of this.#rows) {
      const stamp = stamps?.[phase];
      show(gap, stamp ? stamp.distance.toFixed(2) + ' m' : '—');
      show(time, stamp && start ? Math.round(stamp.time - start.time) + ' ms' : '—');
    }
    const level = host ? outsides.level(host) : undefined;
    show(field('lock'), this.#locked ? 'L   Unlock block' : 'L   Lock block');
    show(field('target'), block ? 'Block at ' + block.min.x + ', ' + block.min.z : 'No nearby block');
    show(field('level'), level === undefined ? 'No exterior' : ['Silhouette', 'Preview', 'Full detail'][level]);
    show(field('range'), !host || !outsides.hasNodeDetail(host) ? 'No node detail' :
      'HD · ' + CLOSE_DETAIL_M + ' m' + (level === 2 ? ' / ' + KEEP_DETAIL_M + ' m' : ''));
    show(field('range-feet'), 'Program · ' + DOORSTEP_M + ' m');
    show(field('camera'), block ? 'Camera ' + distanceToBlock(block, graphics.view.position).toFixed(1) + ' m' : '—');
    show(field('feet'), block ? 'Feet ' + distanceToBlock(block, feet).toFixed(2) + ' m' : '—');
    show(field('count'), trace?.pipelines ? trace.pipelines + ' pipelines' : '');
    let status = 'On street';
    if (block) {
      const program = entities.programs.get(block.host);
      const state = interiors.state(block.host);
      if (state === 'entered') status = 'Inside';
      else if (state === 'ready') status = block.visit ? 'Interior ready' : 'Interior retained';
      else if (state === 'failed') status = 'Interior failed';
      else if (state === 'starting') status = trace?.pipelines ? 'Warming scene' : 'Building interior';
      else if (program?.inside === false) status = 'No interior';
      else if (program?.door) status = atDoor(block, feet, entities.player.body.velocity) === undefined ? 'Waiting for approach' : 'Queued';
      else if (block.visit === 'visiting') status = program?.version ? 'Program loaded' : 'Fetching program';
      else if (block.visit) status = block.visit;
    }
    show(field('state'), status);
  }
}

declare module '../World' {
  interface Systems {
    loadMap?: ClientLoadMap;
  }
}

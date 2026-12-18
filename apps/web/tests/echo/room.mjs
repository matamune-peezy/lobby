import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, openSync, closeSync, readFileSync, copyFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { join } from 'node:path';

export class Room {
  children = new Set();
  root = mkdtempSync('/tmp/er-');
  stopping = false;

  constructor(b) {
    try {
      this.setup(b);
    } catch (e) {
      rmSync(this.root, { recursive: true, force: true });
      throw e;
    }
  }

  setup(b) {
    const home = this.root;
    this.env = {
      PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: home, XDG_RUNTIME_DIR: home,
      XDG_CONFIG_HOME: home, XDG_STATE_HOME: home, XDG_CACHE_HOME: home,
      PIPEWIRE_RUNTIME_DIR: home, PIPEWIRE_REMOTE: 'pipewire-0',
      PULSE_RUNTIME_PATH: home + '/pulse', PULSE_SERVER: 'unix:' + home + '/pulse/native',
      PULSE_SINK: b ? 'speakers' : 'phones', ALSA_CONFIG_PATH: home + '/no-hardware.conf',
    };
    mkdirSync(join(home, 'wireplumber/wireplumber.conf.d'), { recursive: true });
    copyFileSync(new URL('./none.conf', import.meta.url), join(home, 'wireplumber/wireplumber.conf.d/none.conf'));
    this.write('no-hardware.conf', 'pcm.!default { type null }');
    this.write('pulse-client.conf', 'autospawn = no\n');
    this.env.PULSE_CLIENTCONFIG = home + '/pulse-client.conf';
    const daemon = readFileSync(new URL('./pipewire.conf', import.meta.url), 'utf8');
    const sink = (name, priority) => `{ factory = adapter args = { factory.name = support.null-audio-sink
      node.name = ${name} node.description = ${name} priority.session = ${priority}
      media.class = Audio/Sink audio.position = [ FL FR ] object.linger = true monitor.passthrough = true } }`;
    this.write('core.conf', daemon.replace('SINKS', b ? sink('speakers', 2000) + '\n' + sink('mix', 100) : sink('phones', 2000)));
  }

  write(name, content) {
    const path = join(this.root, name);
    writeFileSync(path, content);
    return path;
  }

  launch(binary, ...args) {
    if (this.stopping) throw Error('room closing');
    const log = openSync(join(this.root, 'log'), 'a');
    const child = spawn(binary, args, { env: this.env, stdio: ['ignore', log, log], detached: true });
    closeSync(log);
    this.children.add(child);
    child.once('close', () => this.children.delete(child));
    child.on('error', e => { this.error = e; });
    return child;
  }

  run(binary, ...args) {
    if (this.stopping) throw Error('room closing');
    const result = spawnSync(binary, args, { env: this.env, encoding: 'utf8', timeout: 2500, killSignal: 'SIGKILL', maxBuffer: 8e6 });
    if (result.status !== 0) throw Error(binary + ' failed: ' + (result.error ?? result.stderr));
    return result.stdout;
  }

  nodes() {
    return JSON.parse(this.run('pw-dump')).filter(o => o.type === 'PipeWire:Interface:Node');
  }

  async until(check, reason) {
    for (let i = 0; i < 60 && !this.stopping; i++) {
      if (this.error) throw this.error;
      if (check()) return;
      await wait(50);
    }
    throw Error(reason + '\n' + readFileSync(join(this.root, 'log'), 'utf8').slice(-900));
  }

  async start() {
    this.launch('pipewire', '-c', join(this.root, 'core.conf'));
    await this.until(() => existsSync(join(this.root, 'pipewire-0')), 'no private PipeWire socket');
    this.launch('wireplumber');
    await this.until(() => this.nodes().some(n => n.info.props['node.name'] === this.env.PULSE_SINK), 'no sink');
    this.launch('pipewire-pulse');
    await this.until(() => existsSync(join(this.root, 'pulse/native')), 'no private pulse socket');
  }

  async configure(spec) {
    const config = this.write('room.conf', graph(spec));
    this.launch('pipewire', '-c', config);
    await this.until(() => this.nodes().some(n => n.info.props['node.name'] === 'mic'), 'missing mic');
    await wait(200);
  }

  changeDelay() {
    const path = () => this.nodes().find(n => n.info.props['node.name'] === 'path.in');
    this.run('pw-cli', 'set-param', String(path().id), 'Props', '{ params = [ "d:Delay (s)" 0.30 ] }');
    const params = path().info.params.Props.flatMap(p => p.params || []);
    const delay = params[params.indexOf('d:Delay (s)') + 1];
    if (!(Math.abs(delay - .3) < .001)) throw Error('Delay did not change');
  }

  async stop(child) {
    if (!this.children.has(child)) return;
    child.kill('SIGTERM');
    for (let i = 0; i < 20 && this.children.has(child); i++) await wait(25);
    if (this.children.has(child)) child.kill('SIGKILL');
  }

  async close() {
    this.stopping = true;
    await Promise.all([...this.children].map(c => this.stop(c)));
    rmSync(this.root, { recursive: true, force: true });
  }
}

// B: speakers.monitor -> acoustic path -> mix (+ independent near speech or noise)
// -> mic. The other server has only a discard sink, with no path into B.
function graph({ gain = .3, delay = .03, clip = 1, reflections = false }) {
  return `context.properties = { support.dbus = false }
context.spa-libs = { audio.convert.* = audioconvert/libspa-audioconvert support.* = support/libspa-support }
context.modules = [
  { name = libpipewire-module-protocol-native } { name = libpipewire-module-client-node } { name = libpipewire-module-adapter }
  { name = libpipewire-module-filter-chain args = {
    node.description = room
    filter.graph = {
      nodes = [
        { type = builtin label = clamp name = clip control = { Min = ${-clip} Max = ${clip} } }
        { type = builtin label = delay name = d config = { "max-delay" = 1.0 } control = { "Delay (s)" = ${delay} } }
        { type = builtin label = linear name = g control = { Mult = ${gain} Add = 0.0 } }
        ${reflections ? `{ type = builtin label = delay name = first config = { "max-delay" = 1.0 } control = { "Delay (s)" = 0.051 } }
        { type = builtin label = delay name = last config = { "max-delay" = 1.0 } control = { "Delay (s)" = 0.118 } }
        { type = builtin label = mixer name = sum control = { "Gain 1" = 1.0 "Gain 2" = 0.6 "Gain 3" = 0.35 } }` : ''}
      ]
      links = [
        { output = "clip:Out" input = "d:In" }
        { output = "d:Out" input = "g:In" }
        ${reflections ? `{ output = "g:Out" input = "first:In" } { output = "g:Out" input = "last:In" }
        { output = "g:Out" input = "sum:In 1" } { output = "first:Out" input = "sum:In 2" }
        { output = "last:Out" input = "sum:In 3" }` : ''}
      ]
      inputs = [ "clip:In" ] outputs = [ "${reflections ? 'sum' : 'g'}:Out" ]
    }
    audio.channels = 2 audio.position = [ FL FR ]
    capture.props = { node.name = path.in stream.capture.sink = true target.object = speakers }
    playback.props = { node.name = path.out target.object = mix }
  } }
  { name = libpipewire-module-filter-chain args = {
    node.description = mic
    filter.graph = { nodes = [ { type = builtin label = copy name = c } ] }
    audio.channels = 2 audio.position = [ FL FR ]
    capture.props = { node.name = mix.in stream.capture.sink = true target.object = mix }
    playback.props = { node.name = mic node.description = mic media.class = Audio/Source audio.position = [ FL FR ] }
  } }
]`;
}

// A thousand random games: what is shared stays the same for everybody. Run it with
// `node --test packages/engine/tests/program-games.test.mjs`.
//
// Whose a thing is, is decided in one place (../extras/host/HostProgramJudge.ts), and every copy of the program hears of it over ways
// that are slow, lose things and change their order. These games are a host and three visitors who take, move,
// kick, give and leave things as chance has it, while links drop, tabs hang, clocks are set back, copies and
// the half start anew and the network is full. Everything but the sandbox's walls is the real code: the host's
// side of the program with its judge and its history (../systems/HostPrograms.ts), each visitor's end (../extras/program/ClientProgramChannel.ts),
// and in every copy the runtime that a program gets (../sandbox/inside/things.js). When everybody has
// stopped and the network has had a while, all copies must say the same of every thing and have the same
// history.
//
// The time is made, and so is chance: a game is its number again. `MV_GAME=15 MV_GAMES=1` runs the one that
// a failure names, and `MV_GAMES=20000` as many as that.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SIZE, bytesOfHex, hostWorld } from './two-worlds.mjs';

const { Quaternion, Vector3 } = await import('three');
const { Timeline } = await import('../extras/avatar/PoseInterpolation.ts');
const { saysTheSame } = await import('../extras/program/ProgramSection.ts');
const { VisitorChannel } = await import('../extras/program/ClientProgramChannel.ts');
const wire = await import('../sandbox/wire.ts');

/** The time on every clock at which a game begins, in milliseconds. */
const T = 100_000;

/** How long nobody does anything until all copies agree, at the most, in milliseconds: an owner who hangs is given up after two seconds, or six if they stood still, and a word that did not go is sent again after one. */
const SETTLED_MS = 10_000;

/** Chance that is the same for the same seed: numbers from 0 up to 1. */
function chance(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** What happens later, in the order of its time. */
class Stage {
  now = T;
  #due = [];
  #count = 0;

  after(ms, run) {
    const one = { at: this.now + Math.max(0, ms), n: (this.#count += 1), run };
    let low = 0;
    for (let high = this.#due.length; low < high; ) {
      const middle = (low + high) >> 1;
      if (this.#due[middle].at > one.at || (this.#due[middle].at === one.at && this.#due[middle].n > one.n)) low = middle + 1;
      else high = middle;
    }
    this.#due.splice(low, 0, one);
  }

  /** Lets `ms` pass. */
  pass(ms) {
    const until = this.now + ms;
    while (this.#due.length > 0 && this.#due.at(-1).at <= until) {
      const { at, run } = this.#due.pop();
      this.now = at;
      run();
    }
    this.now = until;
  }

  /** A way that loses nothing and keeps the order: what is late holds up what comes after it. */
  lane(delay) {
    let free = 0;
    return (run) => {
      free = Math.max(free, this.now + delay());
      this.after(free - this.now, run);
    };
  }
}

new Function(readFileSync(new URL('../sandbox/inside/things.js', import.meta.url), 'utf8'))();
const runtimeOf = globalThis.__mv_things;
delete globalThis.__mv_things;

/** One copy of the program of a game, with what its process or its worker hands the runtime: `host` or a visitor's. `up` is given what it says: the messages, and for a tick its number and the body. */
class Copy {
  out = [];
  /** The things, and the entries of the history as the program heard of them. */
  things = [];
  entries = [];
  inside = false;
  #game;
  #up;
  #moving = new Map();

  constructor(game, role, up) {
    this.#game = game;
    this.#up = up;
    this.role = role;
    const { mv, runtime } = runtimeOf({
      role, wire: wire.APP_TABLES, size: SIZE, THREE: { Vector3, Quaternion },
      send: (message) => this.out.push(message), log() {}, fail: (error) => { throw error; },
      now: () => game.stage.now, later: (run, ms) => game.stage.after(ms, run), changed() {},
    });
    this.runtime = runtime;
    if (game.facts) mv.person({ n: 0 });
    for (let n = 0; n < game.count; n += 1) this.things.push(mv.thing(`thing ${n}`, { position: [n - 4, 1, 0], state: n % 2 ? { lap: 0, on: false } : {} }));
    this.history = mv.history({ add: (entry) => this.entries.push(entry), clear: () => void (this.entries = []) });
    runtime.close();
    runtime.start();
    this.answer(0, null);
  }

  answer(n, own) {
    const out = this.out;
    this.out = [];
    this.#up(out, n, own);
  }

  hear(message) {
    this.#game.saw(this, message);
    this.runtime.down(message);
    this.runtime.settle();
    this.answer(0, null);
  }

  tick(n, near) {
    this.runtime.near(near);
    this.runtime.before();
    if (this.#game.playing) this.#play();
    this.runtime.settle();
    this.answer(n, this.runtime.after());
  }

  /** What chance has the program do in a frame. */
  #play() {
    const { random } = this.#game;
    const anywhere = () => [(random() - 0.5) * 11, random() * 4.4, (random() - 0.5) * 11];
    for (const thing of this.things) {
      const dice = random();
      if (!thing.mine) {
        if (dice < 0.04) thing.take();
        // A kick is in the claim.
        if (dice < 0.02 && thing.mine) thing.velocity.set(...anywhere());
      } else if (dice < 0.02) {
        thing.velocity.set(...anywhere());
        thing.give();
        if (dice < 0.005) thing.take();
      } else if (dice < 0.1) this.#moving.set(thing, 1 + Math.floor(random() * 12));
      else if (dice < 0.11) thing.position.set(...anywhere());
      if (!thing.mine || !this.#moving.has(thing)) continue;
      const left = this.#moving.get(thing) - 1;
      if (left > 0) this.#moving.set(thing, left);
      else this.#moving.delete(thing);
      thing.position.x += random() * 0.3 - 0.15;
      thing.position.y += random() * 0.2 - 0.1;
      thing.quaternion.set(random() - 0.5, random() - 0.5, random() - 0.5, random() - 0.5);
      if ('lap' in thing.state) Object.assign(thing.state, { lap: Math.floor(random() * 100), on: random() < 0.5 });
    }
    if (this.role !== 'host') {
      // A copy that plays alone writes a history of its own, which the host's takes the place of.
      if (random() < 0.01) try { this.history.add({ alone: true }); } catch { /* it does not play alone */ }
      return;
    }
    const { sparse } = this.#game;
    if (random() < (sparse ? 0.03 : 0.004)) this.history.clear();
    const dice = random();
    const more = dice < (sparse ? 0.005 : 0.02) ? 60 : dice < (sparse ? 0.02 : 0.2) ? 1 + Math.floor(random() * 3) : 0;
    for (let n = 0; n < more; n += 1) this.history.add({ n: (this.#game.added += 1), text: 'é'.repeat(Math.floor(random() ** 3 * 100)) });
  }
}

/** One of a game's visitors: their page as far as things go, their link to the host, and the way to each other. */
class Player {
  linked = false;
  visiting = false;
  inside = false;
  /** How far their clock is from the world's; until when their page stands still, their copy does, and nothing goes up; and what goes with their poses. */
  ahead;
  still = 0;
  hangs = 0;
  full = 0;
  closing = 0;
  section = { bytes: null, to: [] };
  poses = 0;
  /** When what they say was new last, and when a pose of theirs went out. */
  news = 0;
  sent = 0;
  /** Of everybody whose poses come: the number of the last, and the moment they are drawn at. */
  #heard = new Map();

  constructor(game, index) {
    this.game = game;
    this.key = (0x10 + index).toString(16).repeat(32);
    this.ahead = Math.floor(game.random() * 1e9);
    this.down = game.stage.lane(() => Math.max(game.random() * 20, this.hangs - game.stage.now));
    this.up = game.stage.lane(() => game.random() * 10);
    this.toNode = game.stage.lane(() => game.random() * 100);
    this.begin();
    const turn = () => {
      if (game.stage.now >= this.still) this.#tick();
      game.stage.after(40 + game.random() * 20, turn);
    };
    game.stage.after(game.random() * 50, turn);
    const pose = () => {
      if (game.stage.now >= this.still) this.#pose();
      game.stage.after(125, pose);
    };
    game.stage.after(game.random() * 125, pose);
  }

  /** Another copy, as after a reload of the page. */
  begin() {
    const { game } = this;
    const { stage } = game;
    this.channel?.close(stage.now);
    this.copy = undefined;
    this.speaks = false;
    this.ticks = new Map([[0, { clock: stage.now + this.ahead, at: stage.now }]]);
    this.frames = 0;
    this.answered = 0;
    this.#say(undefined);
    const channel = (this.channel = new VisitorChannel(bytesOfHex(game.manifest), {
      send: (bytes) => {
        if (!this.linked) return 'not-linked';
        if (stage.now < this.full) return 'full';
        const frame = bytes.slice();
        this.toHost(() => void (game.network.visiting.has(this.key) && game.network.say('peerProgram', this.key, frame)));
        return 'queued';
      },
      down: (message) => this.down(() => void copy.hear(message)),
      report() {},
    }, stage.now, game.network.key));
    // As ../systems/ClientPrograms.ts hears a copy, through ../sandbox/program.ts.
    const copy = (this.copy = new Copy(game, 'visitor', (out, n, own) => this.up(() => {
      if (this.channel !== channel) return;
      if (n > 0) this.answered = n;
      if (n > 0 && (own !== null || this.speaks) && this.inside) {
        this.speaks = own !== null;
        this.says(n, own);
      }
      const claims = out.filter((one) => one.t === 'claim');
      if (claims.length > 0) channel.claims(claims, this.ticks.get(this.answered), stage.now);
    })));
    if (this.inside) this.down(() => void copy.runtime.enter());
    else this.down(() => void copy.runtime.leave());
    this.channel.setOpen(this.visiting, stage.now);
  }

  says(tick, body) {
    this.#say(body ? this.channel.says(body, this.ticks.get(tick)) : undefined);
  }

  #say(bytes) {
    const before = this.section;
    this.section = { bytes: bytes ?? null, to: bytes ? this.channel.others() : [] };
    if (!bytes || !before.bytes || before.to !== this.section.to || !saysTheSame(before.bytes, bytes)) this.news = this.game.stage.now;
  }

  #tick() {
    const { stage } = this.game;
    this.channel.tick(stage.now);
    if (this.section.bytes && this.section.to !== this.channel.others()) this.#say(this.section.bytes);
    // A worker that hangs is given no more ticks than one.
    if (!this.inside || stage.now < this.hangs) return;
    if (!this.speaks && this.answered > 0) this.says(this.answered, new Uint8Array());
    for (const before of this.ticks.keys()) if (before < this.answered) this.ticks.delete(before);
    const n = (this.frames += 1);
    this.ticks.set(n, { clock: stage.now + this.ahead, at: stage.now });
    const near = this.channel.near((peer) => this.#heard.get(peer)?.line.moment(stage.now), stage.now);
    const { copy } = this;
    this.down(() => void copy.tick(n, near));
  }

  #pose() {
    const { game } = this;
    const { now } = game.stage;
    // As the client's core sends them for somebody who stands still: once a second while nothing is new.
    if (game.stand && now - this.news >= 500 && now - this.sent < 1_000) return;
    this.sent = now;
    this.poses += 1;
    const said = { n: this.poses, time: game.stage.now + this.ahead, inside: this.inside, ...this.section };
    const { key } = this;
    if (this.linked) {
      game.lose(this, undefined, () => {
        if (!game.network.linked.has(key) || (game.poses.get(key) ?? 0) >= said.n) return;
        game.poses.set(key, said.n);
        const pose = new Float32Array(29);
        pose[0] = said.inside ? 25 : 0;
        pose[2] = 35;
        game.network.say('peerPose', key, pose, said.time, 125);
        if (said.bytes && said.to.includes(game.network.key)) game.network.say('peerSection', key, said.bytes);
      });
    }
    for (const other of game.players) if (other !== this) game.lose(this, other, () => other.heard(key, said));
  }

  /** A pose of somebody else's arrived, and what came with it. */
  heard(peer, { n, time, bytes, to }) {
    const { now } = this.game.stage;
    let one = this.#heard.get(peer);
    if (!one) this.#heard.set(peer, (one = { n: 0, line: new Timeline() }));
    if (n <= one.n) return;
    one.n = n;
    one.line.heard(time, 125, now);
    if (bytes && to.includes(this.key)) this.channel.section(peer, bytes, now);
  }

  step(inside) {
    if (this.inside === inside) return;
    this.inside = inside;
    if (!inside) {
      this.speaks = false;
      this.#say(undefined);
    }
    const { copy } = this;
    this.down(() => void (inside ? copy.runtime.enter() : copy.runtime.leave()));
  }

  /** The link to the host opens, at both ends: what was sent on the one before does not arrive on it. Not before both have heard that that one closed. */
  link() {
    if (this.linked) return;
    const { game } = this;
    if (game.stage.now < this.closing) return game.stage.after(this.closing - game.stage.now, () => this.link());
    this.linked = true;
    const open = () => this.linked && this.open === open;
    this.open = open;
    const way = (run) => () => void (open() && run());
    const up = game.stage.lane(() => game.late());
    const down = game.stage.lane(() => game.late());
    this.toHost = (run) => up(way(run));
    this.toPage = (run) => down(way(run));
    game.network.linked.add(this.key);
    game.network.say('peerJoined', this.key, this.key);
    this.channel.linkUp(game.stage.now);
  }

  /** It closes, and each end hears so at a time of its own. */
  unlink() {
    if (!this.linked) return;
    const { game } = this;
    this.linked = false;
    this.closing = game.stage.now + 200;
    game.stage.after(game.random() * 200, () => {
      game.network.linked.delete(this.key);
      game.network.say('peerLeft', this.key);
    });
    const { channel } = this;
    game.stage.after(game.random() * 200, () => void channel.linkLost(game.stage.now));
  }

  /** The node says that the visit begins, or is over: to the host and to the page. One begins no sooner than the host has heard that the last is over. */
  visit(visiting) {
    if (this.visiting === visiting) return;
    const { game } = this;
    if (visiting && game.stage.now < this.closing) return game.stage.after(this.closing - game.stage.now, () => this.visit(true));
    this.visiting = visiting;
    if (!visiting) this.closing = game.stage.now + 200;
    this.toNode(() => {
      if (visiting) game.network.visiting.add(this.key);
      else game.network.visiting.delete(this.key);
      game.network.say(visiting ? 'visitorJoined' : 'visitorLeft', this.key);
    });
    this.channel.setOpen(visiting, game.stage.now);
  }

  arrive() {
    this.link();
    this.visit(true);
    this.step(true);
  }
}

/** One game: the host's world, its half and three visitors. */
class Game {
  playing = true;
  added = 0;
  halves = [];
  /** What the copies were told, and what went wrong, by how often. */
  told = { refused: 0, lost: 0, offline: 0, emptied: 0 };
  /** The latest turn of each thing that any copy was told. */
  changed = [];
  /** The number of the last pose of each visitor that came to the host. */
  poses = new Map();
  section = { bytes: null, to: [] };

  constructor(seed) {
    this.random = chance(seed);
    /** Whether the visitors stand still all the while, whatever their copies do. They walk in every other game. */
    this.stand = seed % 2 === 0;
    /** Whether the history is emptied about as often as it is added to, so that a game may end with nothing in it. */
    this.sparse = seed % 3 === 0;
    this.stage = new Stage();
    this.count = 1 + Math.floor(this.random() * 8);
    this.facts = this.random() < 0.5;
    // Who stands still is heard of so seldom that a network which loses a third of everything takes their things from them.
    this.lost = this.random() * (this.stand ? 0.1 : 0.3);
    this.slow = 10 + this.random() * 150;
  }

  /** How long something that arrives for certain takes: now and then it was lost first, and sent again. */
  late() {
    return this.slow * (0.5 + this.random()) + (this.random() < 0.05 ? 200 + this.random() * 600 : 0);
  }

  /** Something that may be lost, or overtaken, on its way from `from` to `to`. */
  lose(from, to, arrives) {
    if (this.random() < this.lost || (to && this.apart(from, to))) return;
    this.stage.after(this.slow * (0.3 + this.random() * 1.5), arrives);
  }

  /** A copy is told something by the host: what of it shows that the game was one. */
  saw(copy, message) {
    if (message.t === 'offline') this.told.offline += 1;
    if (message.t === 'past') {
      if (copy.round !== undefined && message.round !== copy.round) this.told.emptied += 1;
      copy.round = message.round;
    }
    if (message.t !== 'things') return;
    for (const { index, turn } of message.list) this.changed[index] = turn;
    this.told.refused += message.list.filter(({ refused }) => refused).length;
    if (copy.role === 'host') this.told.lost += message.list.filter(({ owner, spot }) => owner === 0 && spot.length === 0).length;
  }

  /** Whether two visitors have no link to each other. */
  apart(one, other) {
    return this.alone && (one === this.alone || other === this.alone);
  }

  async begin() {
    const { stage } = this;
    const one = await hostWorld({ after() {} }, { source: 'export function init() {}', byHand: true, start: (program, on) => this.#half(on), restartMs: [300] });
    this.one = one;
    const network = (this.network = one.network);
    network.sendProgram = (peer, bytes) => {
      const player = this.players.find(({ key }) => key === peer);
      if (!network.linked.has(peer) || !network.visiting.has(peer)) return 'not-linked';
      if (stage.now < this.full) return 'full';
      const copy = bytes.slice();
      player.toPage(() => void player.channel.receive(copy, stage.now));
      return 'queued';
    };
    network.setSection = (bytes, to) => {
      this.section = { bytes, to };
      return true;
    };
    one.world.resync(T);
    this.players = [];
    this.full = 0;
    await one.tick(T);
    await one.tick(T);
    this.manifest = one.manifest();
    this.players = [1, 2, 3].map((index) => new Player(this, index));
    // Somebody may have no link to the others all the time: what they do comes by way of the host alone.
    if (this.random() < 0.3) this.alone = this.players[0];
    for (const player of this.players) stage.after(this.random() * 2_000, () => void (this.playing && player.arrive()));
    const tick = () => {
      one.world.tick(stage.now);
      stage.after(50, tick);
    };
    stage.after(50, tick);
    let poses = 0;
    const pose = () => {
      const { bytes, to } = this.section;
      const said = { n: (poses += 1), time: stage.now, bytes, to };
      for (const player of this.players) if (player.linked) this.lose(undefined, undefined, () => void (player.linked && player.heard(network.key, said)));
      stage.after(125, pose);
    };
    stage.after(125, pose);
    const trouble = () => {
      if (this.playing) this.#trouble();
      stage.after(200, trouble);
    };
    stage.after(1_000, trouble);
  }

  /** Starts a host half: the host's copy of the program, in a process of its own. */
  #half(on) {
    const { stage } = this;
    const half = { on, stopped: false };
    const down = stage.lane(() => Math.max(this.random() * 15, (half.hangs ?? 0) - stage.now));
    const up = stage.lane(() => this.random() * 15);
    let speaks = false;
    const copy = new Copy(this, 'host', (out, n, own) => up(() => {
      // As ../sandbox/hostside/HostProgram.ts hands on what its child says.
      for (const one of out) {
        if (one.t === 'declare') on.declares(one);
        else if (one.t === 'claim') on.claims([one]);
        else if (one.t === 'past') on.past(one);
      }
      if (n > 0 && (own !== null || speaks)) {
        speaks = own !== null;
        on.own(n, own);
      }
    }));
    down(() => up(() => void on.built()));
    half.copy = copy;
    const told = (run) => down(() => void (half.stopped || run()));
    this.halves.push(half);
    return {
      tick: (n, time, delta, players, near) => told(() => void copy.tick(n, near.map(({ from, got }) => ({ from, moment: Infinity, got })))),
      things: (shape, list) => told(() => void copy.hear({ t: 'things', shape, list })),
      event() {},
      stop: () => void (half.stopped = true),
    };
  }

  /** What goes wrong, or is done by a person and not by a program. */
  #trouble() {
    const { random, stage } = this;
    const player = this.players[Math.floor(random() * 3)];
    const later = (ms, run) => stage.after(200 + random() * ms, () => void (this.playing && run()));
    const dice = random();
    if (dice < 0.08) {
      player.step(false);
      later(1_000, () => player.step(true));
    } else if (dice < 0.11) {
      player.unlink();
      later(1_500, () => player.link());
    } else if (dice < 0.14) player.still = stage.now + random() * 3_000;
    else if (dice < 0.17) player.hangs = stage.now + random() * 3_000;
    else if (dice < 0.19) player.full = stage.now + random() * 1_500;
    else if (dice < 0.21) this.full = stage.now + random() * 1_000;
    else if (dice < 0.24) player.ahead -= Math.min(player.ahead, Math.floor(random() ** 4 * 1e8));
    else if (dice < 0.25) player.begin();
    else if (dice < 0.265) {
      player.visit(false);
      later(800, () => player.visit(true));
    } else if (dice < 0.27) this.halves.at(-1).on.ended('exit', 'it went');
    else if (dice < 0.28) this.halves.at(-1).hangs = stage.now + random() * 1_000;
  }

  /** Everybody stops, and everything that was broken is whole again but for what the network does all the time. */
  rest() {
    this.playing = false;
    this.full = 0;
    for (const player of this.players) {
      player.still = player.hangs = player.full = 0;
      player.arrive();
    }
  }

  /** How often the things of the last run changed hands, as the host told its visitors last. */
  turns() {
    return this.changed.reduce((all, turn) => all + turn, 0);
  }

  /** In what the copies do not agree, as a sentence, or undefined. */
  differs() {
    const copies = [this.halves.at(-1).copy, ...this.players.map(({ copy }) => copy)];
    const numbers = [0, ...this.players.map(({ channel }) => channel.me)];
    if (numbers.slice(1).includes(0)) return `who is welcomed: ${numbers}`;
    for (const [index, first] of copies[0].things.entries()) {
      for (const [at, copy] of copies.entries()) {
        const thing = copy.things[index];
        const said = `copy ${at} (number ${numbers[at]}) of ${thing.name}`;
        if (thing.owner !== first.owner) return `${said}: the owner is ${thing.owner}, and at the half ${first.owner}`;
        if (thing.mine !== (thing.owner === numbers[at])) return `${said}: mine is ${thing.mine}`;
        const far = thing.position.distanceTo(first.position);
        if (!(far < 1e-3)) return `${said}: it is ${far} m from where the half has it`;
        if (!(Math.abs(thing.quaternion.dot(first.quaternion)) > 0.99999)) return `${said}: it is turned another way`;
        if (JSON.stringify(thing.state) !== JSON.stringify(first.state)) return `${said}: its state is ${JSON.stringify(thing.state)}, and at the half ${JSON.stringify(first.state)}`;
      }
    }
    for (const [at, { entries }] of copies.entries()) {
      if (JSON.stringify(entries) !== JSON.stringify(copies[0].entries)) return `copy ${at}: ${entries.length} entries from ${JSON.stringify(entries[0])} on, and at the half ${copies[0].entries.length} from ${JSON.stringify(copies[0].entries[0])} on`;
    }
    return undefined;
  }
}

test('a thousand random games: at the end every copy says the same of every thing, and has the same history', { timeout: 600_000 }, async (t) => {
  const [games, first] = [Number(process.env.MV_GAMES ?? 1_000), Number(process.env.MV_GAME ?? 1)];
  const sum = { games: 0, turns: 0, refused: 0, lost: 0, offline: 0, emptied: 0, runs: 0, visitors: 0, half: 0, entries: 0 };
  let longest = 0;
  for (let seed = first; seed < first + games; seed += 1) {
    const game = new Game(seed);
    await game.begin();
    const { stage } = game;
    stage.pass(8_000);
    game.rest();
    const rested = stage.now;
    while (game.differs() && stage.now - rested < SETTLED_MS) stage.pass(250);
    assert.ok(!game.differs(), `game ${seed}, ${SETTLED_MS} ms after everybody stopped: ${game.differs()}`);
    longest = Math.max(longest, stage.now - rested);
    // And it stays so.
    stage.pass(2_000);
    assert.ok(!game.differs(), `game ${seed}, two seconds after all agreed: ${game.differs()}`);
    const { things, entries } = game.halves.at(-1).copy;
    sum.games += 1;
    sum.turns += game.turns();
    sum.runs += game.halves.length;
    sum.entries += entries.length;
    for (const { owner } of things) sum[owner === 0 ? 'half' : 'visitors'] += 1;
    for (const [what, count] of Object.entries(game.told)) sum[what] += count;
    game.one.end();
  }
  t.diagnostic(`${JSON.stringify(sum)}; the slowest agreed ${longest} ms after everybody stopped`);
  // Games in which nothing was taken from anybody, or nothing went wrong, would show nothing.
  if (games >= 100) for (const [what, count] of Object.entries(sum)) assert.ok(count > games / 10, `${what}: ${count} in ${games} games`);
});

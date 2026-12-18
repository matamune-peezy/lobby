// A yard to play in together: a ball that anybody kicks, a car for two, and a wall that keeps what is shot at it.
//
//   walk into the ball   kicks it
//   E    beside the car: gets in, at the wheel if nobody is there. In the car: gets out
//   WASD at the wheel: drives, and kicks the ball with the car
//   F    shoots at the wall
//   C    sits down, and stands up
//   G    has a machine shoot at the wall 2,000 times
//
// It is written from packages/engine/program.d.ts alone, as a visitor's agent would write it, and the suite of shared
// things plays in it (../../../things.mjs). For that suite there are a few small boxes under the floor whose
// places say what this copy knows (`tell`); nobody sees them, and the yard does not need them.
import * as THREE from 'three';
import { scene, world, app, control, thing, person, history } from 'mv';
import { WALL, build, land, look, mend } from './wall.js';

const HALF = 15, R = 0.35, BODY = 0.3; // the yard from its middle to a wall, the ball, and half a person's width
const CAR = { w: 1.8, l: 3.6, reach: 3 };
const { clamp, damp } = THREE.MathUtils;

// ---- what is shared ----

const me = person({ sits: false });
const ball = thing('ball', { position: [0, R, 5] });
const car = thing('car', { position: [8, 0, 2], yaw: 0.6, state: { steer: 0 } });
const bench = thing('seat beside the driver'); // it is nowhere: all that counts is whose it is
const shots = history({ add: fly, clear });

/** The two seats: what one must have to sit there, and where it is in the car. Whoever has the car drives it. */
const SEATS = [{ of: car, at: [-0.45, 0.35, 0.1] }, { of: bench, at: [0.45, 0.35, 0.1] }];
/** The seat this visitor took. It is over in the frame in which that is not `mine` any more. */
let seat = null;

// ---- what moves, for whichever copy moves it ----

function roll(dt) {
  const { position: p, velocity: v } = ball;
  v.y -= 9.8 * dt;
  p.addScaledVector(v, dt);
  if (p.y < R) {
    p.y = R;
    v.y = Math.abs(v.y) < 0.8 ? 0 : -v.y * 0.5;
    const left = Math.exp(-1.2 * dt) * Math.max(0, 1 - (0.6 * dt) / (Math.hypot(v.x, v.z) || 1));
    v.x *= left; v.z *= left;
  }
  for (const axis of ['x', 'z']) if (Math.abs(p[axis]) > HALF - R) { p[axis] = Math.sign(p[axis]) * (HALF - R); v[axis] *= -0.6; }
}

const ahead = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0), turned = new THREE.Quaternion();
/** With nobody at the wheel it rolls out. */
function drive(dt, [right, forward]) {
  ahead.set(0, 0, -1).applyQuaternion(car.quaternion);
  let speed = clamp(car.velocity.dot(ahead) + forward * 7 * dt, -4, 12) * Math.exp(-(forward ? 0.2 : 1.5) * dt);
  if (!forward && Math.abs(speed) < 0.1) speed = 0;
  car.state.steer = damp(car.state.steer, -right * 0.5, 8, dt);
  car.quaternion.premultiply(turned.setFromAxisAngle(UP, ((speed * car.state.steer) / 2.4) * dt));
  car.velocity.set(0, 0, -1).applyQuaternion(car.quaternion).multiplyScalar(speed);
  car.position.addScaledVector(car.velocity, dt);
  for (const axis of ['x', 'z']) if (Math.abs(car.position[axis]) > HALF - 2) { car.position[axis] = Math.sign(car.position[axis]) * (HALF - 2); car.velocity.multiplyScalar(0.3); }
}

// ---- the wall ----

/** The shots that have not landed yet, and how many there were. */
let flying = [], count = 0;

/** One more shot, in every copy: [x and y on the wall in centimetres, colour, who]. */
function fly([x, y, colour, who], late) {
  const shot = { n: (count += 1), x: x / 100, y: y / 100, colour, left: late || world.isHost ? 0 : 0.35, from: null, who };
  if (shot.left > 0) flying.push(shot);
  else land(shot.n, shot.x, shot.y, shot.colour);
}

function clear() { flying = []; count = 0; mend(); }

/** The shot counts. It is the host half's to say so, or that of a copy that plays alone. */
function keep(shot) { if (!shots.add(shot)) { shots.clear(); shots.add(shot); } }

function hostHalf() {
  // A visitor's word is a claim: it is held to what a shot is, and that its sender is inside.
  app.on('shot', (data, from) => {
    const [x, y, colour] = Array.isArray(data) ? data : [];
    if (![x, y, colour].every(Number.isInteger) || Math.abs(x) > WALL.width * 50 || y < 0 || y > WALL.height * 100 || colour < 0 || colour > 7) return;
    if (world.players().some(({ id }) => id === from)) keep([x, y, colour, from]);
  });
  app.on('machine', () => {
    for (let n = 0; n < 2000; n++) keep([Math.round((Math.random() - 0.5) * WALL.width * 100), Math.round(Math.random() * WALL.height * 100), n % 8, 0]);
  });
}

// ---- the picture ----

const bodies = new Map(), rockets = [], marks = {};
let ballMesh, carMesh, wheel, hold = null;

export function init() {
  if (world.isHost) return hostHalf();
  const paint = (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.8 });
  const add = (mesh, name) => { mesh.name = name; scene.add(mesh); return mesh; };
  scene.background = new THREE.Color(0x9fc4dd);
  scene.userData.passable = true; // the program pushes the ball and the car itself, and draws the people
  scene.add(new THREE.HemisphereLight(0xffffff, 0x55604a, 2.5));
  add(new THREE.Mesh(new THREE.BoxGeometry(2 * HALF, 0.1, 2 * HALF), paint(0x6b8f5a)), 'floor').position.y = -0.05;
  ballMesh = add(new THREE.Mesh(new THREE.IcosahedronGeometry(R, 2), paint(0xffffff)), 'ball');
  carMesh = add(new THREE.Mesh(new THREE.BoxGeometry(CAR.w, 0.5, CAR.l).translate(0, 0.5, 0), paint(0xcc3322)), 'car');
  wheel = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.03, 8, 16), paint(0x222222));
  wheel.position.set(-0.45, 0.95, -0.5);
  carMesh.add(wheel);
  for (let n = 0; n < 12; n++) { rockets.push(add(new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), paint(0x333333)), 'rocket')); rockets[n].visible = false; }
  for (const name of ['ball', 'car', 'bench', 'wall', 'clock']) marks[name] = add(new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.01, 0.01), paint(0)), `says ${name}`);
  build(scene);
  tell(0);
  world.set({ people: false }); // this program draws them, so that they can sit in the car
  app.on('leave', (id) => {
    const body = bodies.get(id);
    if (!body) return;
    bodies.delete(id);
    scene.remove(body);
    body.geometry.dispose(); body.material.dispose();
  });
}

/** The body of somebody, made when they are first drawn. */
function bodyOf(id) {
  let body = bodies.get(id);
  if (!body) {
    body = new THREE.Mesh(new THREE.CapsuleGeometry(BODY, 0.9).translate(0, 0.75, 0), new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL((id * 0.37) % 1, 0.5, 0.5) }));
    body.name = `body ${id}`;
    scene.add(body);
    bodies.set(id, body);
  }
  return body;
}

/** Draws somebody who has a seat: in the car, as the car is, and not where they themselves are said to be. */
function drawSeated(body, { at }) {
  body.visible = true;
  body.position.fromArray(at).applyQuaternion(car.quaternion).add(car.position);
  body.quaternion.copy(car.quaternion);
  body.scale.y = 0.6;
}

const way = new THREE.Euler(), head = new THREE.Quaternion();
function drawOther({ id, position, head: { rotation }, state }) {
  const body = bodyOf(id), taken = SEATS.find(({ of }) => of.owner === id);
  if (taken) return drawSeated(body, taken);
  body.visible = true;
  body.position.set(...position);
  body.rotation.set(0, way.setFromQuaternion(head.fromArray(rotation), 'YXZ').y, 0);
  body.scale.y = state.sits ? 0.6 : 1;
}

/** What this copy knows, for a test to read: the places of boxes under the floor. */
function tell(time) {
  const of = (one) => [one.owner, -1, one.mine ? 1 : 0];
  marks.ball.position.set(...of(ball)); marks.car.position.set(...of(car)); marks.bench.position.set(...of(bench));
  marks.wall.position.set(look(), -1, count - flying.length);
  marks.clock.position.set(time, -1, world.me);
}

// ---- the visitor ----

/** Whoever touches the ball has it, and from then on their copy moves it. */
function touch(x, z, reach, speed) {
  const off = new THREE.Vector3(ball.position.x - x, 0, ball.position.z - z);
  if (off.length() > reach + R || ball.position.y > 1.8) return;
  ball.take();
  ball.velocity.copy(off.setLength(3 + speed)).setY(2);
}

function getIn(x, z) {
  if (Math.hypot(car.position.x - x, car.position.z - z) > CAR.reach) return;
  seat = SEATS.find(({ of }) => of.owner === 0) ?? null;
  if (!seat) return;
  seat.of.take();
  hold = control.take();
}

function getOut() {
  seat?.of.give();
  seat = null;
  hold?.release();
  hold = null;
}

function shoot({ origin, direction }) {
  const t = (WALL.z - origin[2]) / direction[2], x = origin[0] + direction[0] * t, y = origin[1] + direction[1] * t;
  if (!(t > 0) || Math.abs(x) > WALL.width / 2 || y < 0 || y > WALL.height) return;
  const shot = [Math.round(x * 100), Math.round(y * 100), world.me % 8];
  if (world.me === 0) keep([...shot, 0]);
  else app.send('shot', shot);
}

export function frame(f) {
  // First what this copy moves: the host half's copy as well as a visitor's.
  if (seat && (!seat.of.mine || !hold.held)) getOut(); // somebody was first, or the program lost control
  if (ball.mine) roll(f.delta);
  if (car.mine) drive(f.delta, seat === SEATS[0] ? f.input.move : [0, 0]);
  if (world.isHost) return;

  // Then what the visitor does.
  const [x, , z] = f.me.position, { input } = f;
  if (input.pressed('KeyE')) { if (seat) getOut(); else getIn(x, z); }
  if (input.pressed('KeyC')) me.sits = !me.sits;
  if (input.pressed('KeyF')) shoot(f.me.ray);
  if (input.pressed('KeyG')) app.send('machine');
  if (!seat) touch(x, z, BODY, Math.hypot(f.me.velocity[0], f.me.velocity[2]));
  else if (seat === SEATS[0]) touch(car.position.x, car.position.z, 1.4, car.velocity.length());

  // And the picture.
  for (const body of bodies.values()) body.visible = false;
  f.others.forEach(drawOther);
  if (seat) {
    drawSeated(bodyOf(world.me), seat); // whoever sits in the car sees themselves from behind
    const at = hold.player.position.fromArray(seat.at).applyQuaternion(car.quaternion).add(car.position);
    const look = Math.atan2(-f.me.ray.direction[0], -f.me.ray.direction[2]);
    hold.player.yaw = look;
    hold.camera.position.set(at.x + Math.sin(look) * 5, at.y + 2.5, at.z + Math.cos(look) * 5);
    hold.camera.lookAt(at.x, at.y + 1, at.z);
  }
  ballMesh.position.copy(ball.position);
  carMesh.position.copy(car.position); carMesh.quaternion.copy(car.quaternion);
  wheel.rotation.set(-0.4, 0, car.state.steer * 3);

  rockets.forEach((rocket) => { rocket.visible = false; });
  flying = flying.filter((shot, n) => {
    shot.from ??= bodies.get(shot.who)?.position.clone().setY(1.4) ?? new THREE.Vector3(x, 1.4, z);
    shot.left -= f.delta;
    if (shot.left <= 0) { land(shot.n, shot.x, shot.y, shot.colour); return false; }
    if (rockets[n]) { rockets[n].visible = true; rockets[n].position.set(shot.x, shot.y, WALL.z).lerp(shot.from, shot.left / 0.35); }
    return true;
  });
  tell(f.time);
}

export function leave() { getOut(); }

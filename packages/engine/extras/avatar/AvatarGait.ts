// The ground cycle is described at the soles. A stance travels backwards at ground
// speed, then the other leg carries the weight while the free foot recovers.
import * as THREE from 'three';
import type { Motion } from './AvatarAnimations';
import type { Pose } from './AvatarPose';
import { JOINT, SIDES, foot, hand, lowerArm, lowerLeg, measure, upperArm, upperLeg, type Side } from './AvatarSkeleton';

const { clamp, damp, lerp, smoothstep } = THREE.MathUtils;
const TAU = 2 * Math.PI;
const bind = measure();
const leg = bind.leg.upper + bind.leg.lower;
const ankle = bind.joints[JOINT.rightFoot].y;
const pelvis = bind.joints[JOINT.hips];
const hip = bind.joints[JOINT.rightUpperLeg];
const HEEL = 0.065, TOE = 0.18;

export const runWeight = (speed: number) => smoothstep(speed, 1.85, 3);
// Shuffle at low lateral speeds. At a run, turn the legs into the path
// while the chest and head can still look towards the camera's heading.
function bearing(speed: number, forward: number, strafe: number): number {
  const along = forward / Math.max(0.01, speed);
  return -strafe / Math.max(0.01, speed) * smoothstep(along, -0.92, -0.1)
    * (0.08 + 1.39 * smoothstep(speed, 0.85, 3.25));
}

const stride = (speed: number, run: number, lateral: number, along: number) =>
  Math.min(3.5, 0.83 + 0.408 * speed + 0.14 * run) * (1 - 0.4 * lateral) * (1 + 0.24 * Math.min(0, along));

/** Two steps per cycle. A shuffle or a pivot needs steps even at low ground speed. */
export function cadence(speed: number, forward: number, strafe: number, turn: number): number {
  const heading = bearing(speed, forward, strafe);
  const c = Math.cos(heading), s = Math.sin(heading);
  const lateral = Math.abs(strafe * c + forward * s) / Math.max(0.38, speed);
  const along = (forward * c - strafe * s) / Math.max(0.38, speed);
  const rate = speed / stride(speed, runWeight(speed), lateral, along);
  return Math.max(Math.min(rate, 2.35), Math.min(1.65, Math.abs(turn) * 0.47));
}

// A live foot remembers the point on the ground under the unrolled shoe. The
// analytical stride already cancels translation at steady speed. This corrects
// for a curved path, a change of speed, or movement of an interpolated peer.
class Contact {
  private planted = false;

  private x = 0;
  private z = 0;
  private yaw = 0;
  private dx = 0;
  private dz = 0;
  private twist = 0;

  reset(): void {
    this.planted = false;
    this.dx = this.dz = this.twist = 0;
  }

  place(target: Foot, swing: number, root: THREE.Vector3, yaw: number, scale: THREE.Vector3): void {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    if (swing === 0) {
      if (!this.planted) {
        this.x = root.x + c * target.x * scale.x + s * target.z * scale.z;
        this.z = root.z - s * target.x * scale.x + c * target.z * scale.z;
        this.yaw = yaw + target.yaw;
      }
      const x = this.x - root.x, z = this.z - root.z;
      this.dx = (c * x - s * z) / scale.x - target.x;
      this.dz = (s * x + c * z) / scale.z - target.z;
      const angle = this.yaw - yaw - target.yaw;
      this.twist = clamp(Math.atan2(Math.sin(angle), Math.cos(angle)), -0.54, 0.54);
    }
    this.planted = swing === 0;
    // Carry the offset into toe-off and release it before the next heel strike.
    // Bound the stretch on abrupt reversals and corrections to a peer's path.
    const weight = 1 - smoothstep(swing, 0, 0.63);
    const shift = weight * Math.min(1, 0.13 / Math.max(0.001, Math.hypot(this.dx, this.dz)));
    target.x += shift * this.dx;
    target.z += shift * this.dz;
    target.yaw += weight * this.twist;
  }
}

/** History needed by one live, grounded humanoid. Distant poses have no contacts. */
export class Footwork {
  readonly right = new Contact();
  readonly left = new Contact();
  private speed = 0;
  pace = 0;
  along = 0;
  across = 0;
  run = 0;
  weight = 0;
  bearing = 0;
  acceleration = 0;
  landing = 0;
  turn = 0;

  reset(): void {
    this.right.reset();
    this.left.reset();
    this.pace = this.along = this.across = this.run = 0;
    this.bearing = this.weight = this.speed = this.acceleration = this.landing = this.turn = 0;
  }

  advance(motion: Motion, turn: number, delta: number, landing: number): void {
    const { speed, forward, strafe } = motion;
    // Reversing a key can flip the direction in one frame even when velocity
    // is filtered. Give the limbs time to brake before they swing back.
    this.bearing = damp(this.bearing, bearing(speed, forward, strafe), 14, delta);
    const c = Math.cos(this.bearing), s = Math.sin(this.bearing);
    this.along = damp(this.along, (forward * c - strafe * s) / Math.max(0.38, speed), 18, delta);
    this.across = damp(this.across, (strafe * c + forward * s) / Math.max(0.38, speed), 18, delta);
    this.pace = damp(this.pace, speed, 25, delta);
    this.run = damp(this.run, runWeight(speed), 18, delta);
    const change = (speed - this.speed) / Math.max(delta, 0.001);
    const target = smoothstep(speed, 0.04, 0.82);
    this.weight = damp(this.weight, target, 14, delta);
    if (Math.abs(this.weight - target) < 0.001) this.weight = target;
    this.speed = speed;
    this.acceleration = damp(this.acceleration, clamp(change / 12, -1, 1), 10, delta);
    this.turn = damp(this.turn, clamp(turn, -5, 5), 14, delta);
    this.landing = Math.max(landing, this.landing * Math.exp(-11 * delta));
  }
}

const orientation = new THREE.Quaternion();
const rotation = new THREE.Quaternion();
const angles = new THREE.Euler();

// Round the corner of min/max with a quadratic where two limits nearly
// coincide. Outside this band the original constraint is exact.
function roundCorner(gap: number, width: number): number {
  return gap < width ? (width - gap) ** 2 / (4 * width) : 0;
}

function lower(a: number, b: number, width: number): number {
  return Math.min(a, b) - roundCorner(Math.abs(a - b), width);
}

// Scratch targets shared by the two legs in a pose. Solve the pelvis height
// against both ankles before calculating either knee.
class Foot {
  x = 0;
  z = 0;
  yaw = 0;
  pitch = 0;
  lift = 0;
  private readonly socket = new THREE.Vector3();

  reach(side: Side, hips: THREE.Vector3, swing: number): number {
    const free = smoothstep(this.lift, 0, 0.052);
    // Rock about the heel on arrival and the ball of the foot at toe-off.
    const pivot = this.pitch > 0 ? HEEL : -TOE;
    const c = Math.cos(this.pitch), s = Math.sin(this.pitch);
    // During swing neither end of the shoe is fixed. Blend the two height
    // constraints as the sole levels out, so switching pivots has no kink.
    const gap = (HEEL + TOE) * Math.abs(s);
    this.lift += roundCorner(gap, swing * this.lift * 2.6);
    this.lift += ankle * c + pivot * s;
    const roll = ankle * s + pivot * (1 - c);
    this.x += Math.sin(this.yaw) * roll;
    this.z += Math.cos(this.yaw) * roll;
    this.socket.set(side * hip.x, hip.y - pelvis.y, 0).applyQuaternion(orientation);
    this.socket.x += hips.x;
    this.socket.z += hips.z;
    const dx = this.x - this.socket.x, dz = this.z - this.socket.z;
    // During an abrupt reversal a contact may be behind a leg's reach.
    // Shorten that step instead of jerking the pelvis down and back up.
    const reach = leg - 0.003;
    const down = pelvis.y + hips.y + this.socket.y - this.lift;
    const radius = Math.sqrt(Math.max(0, reach ** 2 - Math.max(0, down - 0.025) ** 2));
    const ratio = Math.min(1, radius / Math.max(0.001, Math.hypot(dx, dz)));
    this.x = this.socket.x + dx * ratio;
    this.z = this.socket.z + dz * ratio;
    const vertical = Math.sqrt(Math.max(0, reach ** 2 - ratio ** 2 * (dx * dx + dz * dz)));
    // A free foot can tuck up instead of pulling the body down mid-flight.
    const limit = this.lift + vertical - this.socket.y - pelvis.y;
    const extra = hips.y - limit + 0.012;
    const tuck = free * (Math.max(0, extra) + roundCorner(Math.abs(extra), 0.01 * swing));
    this.lift += tuck;
    return limit + tuck;
  }

  solve(pose: Pose, side: Side): void {
    // Work in the toe's vertical plane. Roll that plane towards the ankle,
    // then solve the equal-length thigh and shin as an isosceles triangle.
    const dx = this.x - this.socket.x, dz = this.z - this.socket.z;
    const down = pelvis.y + pose.hips.y + this.socket.y - this.lift;
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    const across = dx * c - dz * s, depth = dx * s + dz * c;
    const roll = Math.atan2(across, Math.max(0.04, down));
    const pitch = Math.atan2(-depth, Math.hypot(across, down));
    const bend = Math.acos(Math.min(0.9999, Math.hypot(dx, down, dz) / leg));
    rotation.setFromEuler(angles.set(pitch + bend, this.yaw, roll, 'YZX')).premultiply(orientation);
    pose.setRotation(upperLeg(side), rotation);
    pose.set(lowerLeg(side), -2 * bend);
    // Undo the shin's pitch and roll, preserving the angle of the sole.
    rotation.setFromEuler(angles.set(bend - pitch, 0, -roll, 'XYZ'));
    pose.setRotation(foot(side), rotation.multiply(orientationX.setFromAxisAngle(X, this.pitch)));
  }
}

const X = new THREE.Vector3(1, 0, 0);
const orientationX = new THREE.Quaternion();
const right = new Foot(), left = new Foot();

const origin = new THREE.Vector3();
const unit = new THREE.Vector3(1, 1, 1);

// Curves for our rig, timed against walk 35_01 and jog 35_17 from the CMU
// motion capture database (mocap.cs.cmu.edu, funded by NSF EIA-0196217).
// Interpolate evenly spaced keys with continuous velocity. By default the
// ends are at rest. For the swing, match the speed at which the floor passes.
function curve(keys: readonly number[], t: number, slope = 0, exitSlope = slope): number {
  const n = keys.length - 1;
  const i = Math.min(n - 1, Math.floor(t * n));
  const u = t * n - i;
  const a = keys[i], b = keys[i + 1];
  // Equal keys hold the sole flat. Both neighbours must meet the hold at rest.
  if (a === b) return a;
  const start = i === 0 ? slope / n : keys[i - 1] === a ? 0 : (b - keys[i - 1]) * 0.5;
  const end = i === n - 1 ? exitSlope / n : keys[i + 2] === b ? 0 : (keys[i + 2] - a) * 0.5;
  return lerp(a, b, u * u * (3 - 2 * u)) + u * (1 - u) * (start * (1 - u) - end * u);
}

// A step starts at heel strike. Vertical displacement in metres and the
// small forward surge as the body passes over the supporting leg.
const walkHeight = [-0.053, -0.056, -0.04, -0.024, -0.016, -0.021, -0.032, -0.044, -0.053];
const jogHeight = [-0.042, -0.073, -0.092, -0.086, -0.056, -0.024, -0.009, -0.015, -0.042];
const surge = [-0.008, -0.004, 0.006, 0.011, 0.009, 0.002, -0.005, -0.009, -0.008];

// After toe-off, the heel folds back, passes the support leg, then brakes
// before contact. Travel is a fraction of the planted distance. Clearance
// measures the lowest point of the shoe, not the height of the ankle.
const walkSweep = [0, -0.042, 0.028, 0.196, 0.415, 0.646, 0.856, 1.004, 1];
const jogSweep = [0, -0.166, -0.17, -0.055, 0.093, 0.335, 0.677, 0.991, 1];
const walkLift = [0, 0.022, 0.042, 0.032, 0.018, 0.017, 0.018, 0.012, 0];
const jogLift = [0, 0.057, 0.132, 0.167, 0.109, 0.033, 0.018, 0.028, 0];
const walkRoll = [0.29, 0.104, 0.023, 0, 0, -0.032, -0.129, -0.36, -0.835];
const jogRoll = [0.112, 0.034, 0, -0.025, -0.083, -0.19, -0.414, -0.71, -0.94];
const walkRelease = [-0.835, -1.087, -1.045, -0.809, -0.521, -0.247, -0.014, 0.206, 0.29];
// Radians per stride. Keep the shoe rolling through toe-off instead of
// coming to rest between the stance and swing curves.
const toeRate = -7.8, heelRate = -1.45;
const jogRelease = [-0.94, -1.01, -0.947, -0.84, -0.94, -0.87, -0.39, 0.027, 0.112];

// One whole stride, in radians, measured from the same side's heel strike.
// The upper arm starts forward before the forearm. On the return the wrist
// hangs back while the elbow opens. Jogging keeps the forearms much higher.
const walkArm = [-0.316, -0.28, -0.18, -0.024, 0.12, 0.216, 0.233, 0.173, 0.066, -0.074, -0.202, -0.295, -0.316];
const jogArm = [-0.649, -0.501, -0.339, -0.177, -0.066, 0.024, 0.038, -0.046, -0.2, -0.391, -0.577, -0.692, -0.649];
const walkElbow = [0.319, 0.274, 0.251, 0.297, 0.386, 0.458, 0.465, 0.401, 0.338, 0.32, 0.349, 0.355, 0.319];
const jogElbow = [1.755, 1.699, 1.678, 1.697, 1.745, 1.806, 1.797, 1.685, 1.599, 1.614, 1.71, 1.797, 1.755];

/** Sample a ground pose in bind space. The same cycle supplies the crowd table. */
export function groundPose(
  pose: Pose, motion: Motion, run: number, live?: Footwork,
  root = origin, yaw = 0, scale = unit, height = bind.eye,
): void {
  const { forward, strafe, phase, time, seed } = motion;
  const speed = live?.pace ?? motion.speed;
  const turn = live?.turn ?? 0;
  const effort = live?.acceleration ?? 0;
  const walk = live?.weight ?? smoothstep(speed, 0.04, 0.82);
  const pivot = smoothstep(Math.abs(turn), 0.18, 2.6) * (1 - walk);
  const moving = walk + pivot;
  const sprint = smoothstep(speed, 3, 6);
  const heading = live?.bearing ?? bearing(speed, forward, strafe);
  const c = Math.cos(heading), s = Math.sin(heading);
  const along = live?.along ?? (forward * c - strafe * s) / Math.max(0.38, speed);
  const across = live?.across ?? (strafe * c + forward * s) / Math.max(0.38, speed);
  const lateral = Math.abs(across);
  const length = stride(speed, run, lateral, along);
  // A walk has overlapping contacts. A jog has two short flights per stride.
  const drive = smoothstep(along, 0.38, 0.94);
  const stance = Math.min(lerp(0.595, 0.35, run) - 0.124 * sprint,
    (0.765 - 0.402 * lateral - 0.06 * run + drive * (0.054 - 0.072 * run)) / length);
  const angle = phase * TAU;
  const swing = Math.cos(angle + 0.17);
  const support = Math.sin(angle - 0.21 + run * 0.61);
  const load = 0.5 + 0.5 * Math.cos(2 * angle - 0.5 - 0.25 * run);
  const breath = (1 - moving) * Math.sin(1.74 * time + seed);
  // A slight preference for one shoulder breaks mirror symmetry without
  // changing the distance a step covers or moving a planted foot.
  const bias = walk * Math.sin(seed * 1.63);
  const sway = (1 - moving) * Math.sin(0.79 * time + 2 * seed);
  const drop = clamp(bind.eye - height, -0.02, 0.77);
  const compression = (live?.landing ?? 0) * 0.065;
  const hipYaw = walk * along * lerp(0.084 * swing, -0.068 * Math.cos(angle - 0.21), run);
  const hipRoll = 0.018 * sway + moving * (0.062 - 0.022 * run) * Math.sin(angle - 1.05 + run * 0.36);
  const lean = (0.048 + run * 0.079 + sprint * 0.112) * walk + 0.11 * effort;
  const step = 2 * phase - Math.floor(2 * phase);
  const supportHeight = lerp(curve(walkHeight, step, -0.048), curve(jogHeight, step), run);
  const bob = lerp(lerp(-0.012 - 0.037 * load, 0.02 - 0.093 * load, run)
    + 0.045 * Math.min(0, along) * run * (1 - load), supportHeight, drive);
  const drift = walk * drive * curve(surge, step) * (1 - 1.8 * run);
  const shift = moving * support * (0.031 - 0.015 * run) + 0.014 * sway;
  pose.set('hips', 0, hipYaw + heading, hipRoll).moveHips(shift * c,
    lerp(-0.016, bob, moving) - compression - drop, 0.14 * drop - 0.009 * walk - shift * s + drift);
  orientation.fromArray(pose.rotations, JOINT.hips * 4);

  // The shoulders oppose the pelvis and lead a turn. Let the rib cage and
  // wrists lag the change of direction rather than reversing all at once.
  const twist = hipYaw + walk * along * lerp(0.099 * Math.cos(angle - 0.29), 0.176 * Math.cos(angle + 0.26), run);
  const bank = -across * lean + turn * Math.min(0.036, speed * 0.011);
  const shoulder = walk * (0.035 + 0.014 * run) * Math.sin(angle - 1.87) - 0.016 * bias;
  const absorb = walk * (0.014 + 0.02 * run) * Math.sin(angle * 2 - 0.34 - 0.8 * run);
  pose.set('spine', -lean * along * 0.72 - 0.31 * drop - compression - absorb, -0.58 * twist + turn * 0.034 - 0.24 * heading, bank - hipRoll * 0.81);
  pose.set('chest', -lean * along * 0.28 + 0.014 * breath + absorb * 0.6, -0.42 * twist + turn * 0.028 - 0.28 * heading, shoulder - 0.19 * hipRoll);
  pose.set('neck', 0).set('head', 0);
  for (const side of SIDES) {
    const cycle = phase + (side > 0 ? 0 : 0.5);
    const p = cycle - Math.floor(cycle);
    const beat = -side * Math.cos(angle) * along;
    const offset = cycle + side * 0.018 * bias;
    const reach = offset - Math.floor(offset);
    const pump = lerp(curve(walkArm, reach), curve(jogArm, reach, 1.1), run) * (1 + side * 0.082 * bias);
    const bend = lerp(curve(walkElbow, reach), curve(jogElbow, reach), run) + side * 0.047 * bias;
    const arm = walk * (along * (pump + 0.32 * run) + 0.195 * sprint * beat - run * 0.251 + 0.076 * sprint)
      + 0.041 * sway - side * turn * 0.028;
    const elbow = lerp(0.24, bend - 0.06 * sprint, walk) + 0.029 * breath;
    const out = 0.155 + 0.024 * breath + walk * (0.026 + 0.11 * lateral + 0.038 * run - 0.028 * run * beat);
    const wrist = walk * Math.sin(p * TAU - 0.76);
    pose.set(upperArm(side), arm, -side * (0.052 + 0.059 * run),
      -side * (Math.PI / 2 - out) - 0.12 * across * swing * walk);
    pose.set(lowerArm(side), -0.185 - 0.058 * run - 0.115 * run * beat - 0.047 * wrist, side * elbow, -side * 0.028);
    pose.set(hand(side), -0.13 + 0.084 * wrist, side * (0.031 - 0.094 * wrist), -side * 0.082);

    const shoe = side > 0 ? right : left;
    const recovery = clamp((p - stance) / (1 - stance), 0, 1);
    // The derivative is -length throughout stance and joins both ends of
    // swing smoothly. Flex the knee early in recovery, then reach forward.
    const arc = Math.sin(Math.PI * recovery);
    const fold = Math.sin(TAU * recovery);
    const sweep = smoothstep(recovery, 0, 1) + (0.022 + 0.031 * run) * fold * arc;
    const lead = lerp(0.48, 0.425 - 0.065 * run, smoothstep(along, -1, 0));
    const slope = -(1 - stance) / stance;
    const path = p < stance ? -p : stance * (lerp(curve(walkSweep, recovery, slope), curve(jogSweep, recovery, slope), run) - 1);
    const travel = length * (stance * (lead - drive * run * 0.055) + lerp(sweep - p, path, drive)) * walk;
    const clear = (0.073 + run * 0.2 + sprint * 0.095) * (0.62 + 0.38 * Math.max(0, along)) * (1 + 0.45 * fold);
    const heel = 1 - smoothstep(p, 0, stance * 0.24) + smoothstep(recovery, 0.69, 1);
    const toe = smoothstep(p, stance * 0.62, stance) * (1 - smoothstep(recovery, 0.15, 0.75));
    const spread = 0.127 - (0.042 + 0.025 * drive) * walk + Math.min(0.165, 0.5 * stance * length * lateral) * walk;
    const sideways = length * (stance * 0.5 - p + sweep) * walk * across;
    const width = side * clamp(spread + side * sideways, 0.08 - 0.03 * drive, 0.412);
    const depth = -travel * along + side * (0.026 * (1 - walk) + 0.046 * lateral * walk);
    shoe.x = c * width + s * depth;
    shoe.z = c * depth - s * width;
    const lift = lerp(curve(walkLift, recovery), curve(jogLift, recovery) * (1 + 0.74 * sprint), run);
    const roll = p < stance
      ? lerp(curve(walkRoll, p / stance, heelRate * stance, toeRate * stance), curve(jogRoll, p / stance), run)
      : lerp(curve(walkRelease, recovery, toeRate * (1 - stance), heelRate * (1 - stance)), curve(jogRelease, recovery), run);
    shoe.lift = lerp(arc * arc * walk * clear + 0.08 * run * fold * fold, walk * lift, drive) + arc * arc * 0.064 * pivot;
    shoe.pitch = along * walk * (along < 0 ? 0.55 : 1) * lerp((0.225 - 0.13 * run) * heel - (0.58 + 0.37 * run) * toe, roll, drive);
    shoe.yaw = heading - side * (0.12 - 0.07 * walk) - 0.19 * across * walk;
    if (live) {
      const contact = side > 0 ? live.right : live.left;
      contact.place(shoe, moving > 0 ? recovery : 0, root, yaw, scale);
      // A turn or reversal can bring the planted foot across the other leg.
      const correct = side * Math.max(0, 0.078 - 0.03 * drive - side * (shoe.x * c - shoe.z * s));
      shoe.x += correct * c;
      shoe.z -= correct * s;
    }
  }
  const walking = drive * (1 - run);
  const margin = 0.016 * walking;
  const limit = lower(right.reach(1, pose.hips, walking), left.reach(-1, pose.hips, walking), margin);
  // Ease into full extension on longer steps. A hard stop here locks the
  // supporting knee and abruptly changes its velocity as it starts to bend.
  pose.hips.y = lower(pose.hips.y, Math.max(-0.135, limit), margin);
  orientation.invert();
  right.solve(pose, 1);
  left.solve(pose, -1);
}

/** Keep the takeoff knee ahead through the apex. Open the arms for balance
 * on descent, then bring both feet underneath before the floor arrives. */
export function jumpPose(pose: Pose, motion: Motion, lead: Side, rise: number, height: number): void {
  const up = smoothstep(rise, 0, 5);
  const falling = 1 - smoothstep(rise, -5, 0);
  const tuck = smoothstep(height, 0, 1.15);
  const drive = clamp(motion.forward / 3, -0.45, 1);
  const split = lead * tuck * (0.16 + 0.31 * Math.abs(drive));
  pose.set('hips', 0, 0.2 * split);
  pose.set('spine', -0.075 - 0.11 * tuck, -0.25 * split, -0.09 * clamp(motion.strafe / 3, -1, 1));
  pose.set('chest', 0.04 - 0.05 * drive, -0.19 * split);
  for (const side of SIDES) {
    const knee = 0.21 + tuck * (0.59 + 0.1 * up) + side * split;
    pose.set(upperLeg(side), knee, -side * 0.08, side * (0.07 + 0.07 * tuck));
    pose.set(lowerLeg(side), -0.39 - 0.91 * tuck - 0.1 * side * split);
    pose.set(foot(side), 0.18 + 0.22 * tuck - side * split * 0.64);
    const arm = 0.51 * up - 0.32 * falling - side * split * 1.42;
    pose.set(upperArm(side), arm, -side * 0.08, -side * (1.32 - 0.29 * falling));
    pose.set(lowerArm(side), -0.28, side * (0.42 + 0.61 * tuck));
    pose.set(hand(side), -0.18, 0, -side * 0.08);
  }
}

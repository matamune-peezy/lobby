// One rotational joint, from closed (0) to flat (pi). Torques in N m.
// Approximate free-stop friction and extra breakaway torque of a folding display.
const FRICTION = .216;
const DETENT = .108;
const INERTIA = .00078; // kg m², cover and the fingers opening it
const HZ = 480;
const ramp = (x: number, start: number, end: number) => Math.max(0, Math.min(1, (x - start) / (end - start)));

export class TabletHinge {
  angle = 0;
  wrist = 0;
  #speed = 0;
  #wristSpeed = 0;
  #tick = 0;

  reset(): void {
    this.angle = this.wrist = this.#speed = this.#wristSpeed = this.#tick = 0;
  }

  // Step to the time since the hand started lifting. No accumulated frame-time
  // error, and no catch-up work on resuming a suspended tab or skipping motion.
  advance(ms: number, portrait: boolean): void {
    if (ms >= 1250) {
      this.angle = Math.PI;
      this.wrist = this.#speed = this.#wristSpeed = 0;
      return;
    }
    const target = Math.floor(ms * HZ / 1000);
    while (this.#tick < target) {
      const time = ++this.#tick / HZ;
      const before = this.#speed;
      if (this.angle < Math.PI) {
        const degrees = this.angle * 180 / Math.PI;
        // Fingers build pressure against the catch, then ease off as the lid
        // passes upright. In portrait they carry most of its weight as well.
        const hand = ramp(time, .14, .255)
          * (.364 - .054 * ramp(degrees, 8, 34) - .073 * ramp(degrees, 114, 157));
        const weight = portrait ? .014 * Math.sin(this.angle) : 0;
        // Opposing cam slopes at the ends, with a damped landing at the flat stop.
        const seat = ramp(degrees, 165, 180);
        const cam = DETENT * (seat - ramp(degrees, 14, 0));
        const drag = (.012 + .016 * seat) * this.#speed;
        const torque = hand + cam - weight - drag - FRICTION;
        this.#speed = Math.max(0, before + torque / (INERTIA * HZ));
        this.angle = Math.min(Math.PI, this.angle + this.#speed / HZ);
        if (this.angle === Math.PI) this.#speed = 0;
      }
      // The grip takes the opposite impulse, including the stop. Only the wrist
      // can recoil, so the display never bends backwards or reopens a seam.
      this.#wristSpeed += .22 * (this.#speed - before) - (540 * this.wrist + 35 * this.#wristSpeed) / HZ;
      this.wrist += this.#wristSpeed / HZ;
    }
  }
}

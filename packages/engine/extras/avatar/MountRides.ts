// How the motorbike goes, as anybody would write their own `ride.js`: it is what one begins with and changes. What `ride`
// is given, and the functions it may call, are in ../../sandbox/inside/ride.js and in the tablet.

export const motorbike = `// A motorbike. Space is for all of its tricks:
//   in a turn    it drifts. Steer to tighten or widen it, and let go for a kick (C does this too)
//   straight on  it pulls the front wheel up, for as long as you hold it. So does S with W still down
//   on the brake it stands on its front wheel
const CRUISE = 15, TOP = 21.6, UP = rad(42), UPPER = rad(52), OVER = rad(-32);
let way = 0, charge = 0, rise = 0;

function mount(me) {
  way = charge = rise = 0;
}

// Brings the front to an angle, or with none lets it fall back by its own weight.
function rear(me, to, fall, dt) {
  const was = me.pitch;
  if (to) rise += ((to - was) * 40 - rise * 9) * dt;
  else rise -= Math.sign(was) * fall * dt;
  me.pitch += rise * dt;
  if (!to && me.pitch * was <= 0) me.pitch = rise = 0;
}

function ride(me, keys, dt) {
  // Pulled back with the throttle open.
  const pull = (keys.held('KeyS') || keys.held('ArrowDown')) && (keys.held('KeyW') || keys.held('ArrowUp'));
  const gas = pull ? 1 : keys.y;

  const held = (keys.up || keys.down) && gas >= 0 && me.speed > 4 && me.pitch < rad(12);
  // The side it drifts to is the one it turns to first.
  if (!held) way = 0;
  else if (!way && Math.abs(keys.x) > 0.2) way = Math.sign(keys.x);

  const lift = !way && gas > 0 && (pull || keys.up) && me.speed > 1;
  const stand = gas < 0 && keys.up && Math.abs(me.side) < 2;
  rear(me, lift ? lerp(UP, UPPER, keys.boost) : stand ? OVER * smooth(me.speed, 3, 9) : 0, gas < 0 ? 20 : 9, dt);
  if (!me.grounded) return;

  if (way) {
    drift(rad(48), way + keys.x * 0.45);
    charge = Math.min(1.5, charge + dt);
  } else {
    if (charge > 0.6) me.ahead += charge * 4;
    charge = 0;
    // It cannot turn while it stands, and turns wider the faster it goes, and on one wheel.
    steer(rad(100) * smooth(me.speed, 0, 5) * Math.min(1, 13 / me.speed) * (1 - 0.6 * smooth(Math.abs(me.pitch), 0, UP)));
  }

  drive({ speed: CRUISE, boost: TOP, push: 13, coast: 4, brake: stand ? 13 : 20, gas });
  grip(way ? 1.8 : 7);
}
`;

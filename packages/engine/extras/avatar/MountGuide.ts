// What somebody's coding agent is told of mounts: `MOUNT.md` in their avatar's folder, and what the tablet has them paste.
import { AXES, DRIVERS, MOUNT_BYTES, MOUNT_COLORS, MOUNT_JOINTS, MOUNT_TRIANGLES, MOUNT_WHEELS } from './MountDesign';
import { MAX_BANDS, MAX_SIDES } from './AvatarDesign';
import { JOINTS } from './AvatarSkeleton';
import { FASTEST } from '../world/Riding';

/** The files of a mount are no longer than this, in bytes. */
export const MOUNT_FILE_LIMIT = 32 * 1024;

export const mountFormat = `A mount is what the player rides outside, on the street. F gets them on and off.
It is two files, and each works without a change to the other.

- mount.json is how it looks. It is data, and everybody nearby gets it.
- ride.js is how it goes. It is code that runs on the rider's own page alone, in a
  sandbox. Others see where it takes them.

## mount.json

{"parts":[["body","#d5273a","hull",0,810,-460,300,200,0,810,50,220,170],["front","#ff8a2b","wheel",0,-580,-120,320,130]],
 "joints":{"front":[0,900,-620]},"moves":[["body","roll","turn",48]],"rider":{"seat":[0,860,240],"hands":["front",300,130,230]}}

Lengths are **millimetres**. +Y is up, -Z is ahead, +X is to the right. 0,0,0 is on the
ground where the rider would stand. Lengths are multiples of 10, from -1270 to 1270. The fields:

- "joints": up to ${MOUNT_JOINTS} names with where each one rests. "body" is always there, at 0,0,0, and carries the others.
- "parts": [joint, "#rrggbb", shape, numbers...], placed from their joint, with at most ${MOUNT_COLORS} colours.
  End one with "mirror" for the same on the other side, and with "glow" to have it shine. A glowing
  box, gem or oval is a lamp: a head lamp in front, a tail lamp behind.
  - "wheel" x,y,z, radius,width. It has a tyre, a rim and spokes, turns as it goes and is sprung. At most ${MOUNT_WHEELS}.
  - "hull" x,y,z,width,height, x,y,z,width,height. A bevelled body from one end to the other, which are apart along Z.
  - "box" x,y,z, width,height,depth
  - "gem" x,y,z, width,height,depth
  - "tube" x,y,z, x,y,z, startRadius,endRadius,sides. 3 to ${MAX_SIDES} sides.
  - "oval" x,y,z, width,height,depth,sides,bands. 3 to ${MAX_SIDES} sides, 2 to ${MAX_BANDS} bands.
  - "triangle" x,y,z, x,y,z, x,y,z
- "moves": [joint, axis, driver, amount]. The joint turns about "pitch", "yaw" or "roll" by so many
  degrees, or rises by so many millimetres with "lift". Amounts are even, from -254 to 254. Drivers are
  ${DRIVERS.join(', ')}.
  "time" sways, "distance" goes on with every metre, "speed", "push" and "brake" go to 1, and "turn"
  and "slide" from -1 to 1. Axes are ${AXES.join(', ')}.
- "rider": "seat" [x,y,z], "hands" and "feet" [joint,x,y,z] for the right one, and the left one mirrors
  it. "joints" sets joints of the rider in degrees over how one sits: ${JOINTS.join(', ')}.

At most ${MOUNT_BYTES} packed bytes and ${MOUNT_TRIANGLES} triangles. A part is 2 bytes and its numbers a byte each, so
a wheel is 7, a box 8, a tube or an oval 10 or 11 and a hull 12. "mirror" and "glow" are free. A colour
is 3, a joint 3, a move 2.

## ride.js

function mount(me) {}          // optional: called when they get on
function ride(me, keys, dt) {} // called 50 times a second

What is kept outside the two stays. Metres, seconds and radians.

- Write me.velocity x y z, me.heading, me.pitch (how far its front is up, which others see),
  me.look.yaw, me.look.pitch (the camera), me.fly (no gravity), me.ahead and me.side (speed along its
  front, and to its right).
- Read me.position, me.grounded, me.speed, me.front, me.wall (the way out of a wall it just hit, or
  null), me.time.
- Keys: keys.x and keys.y from -1 to 1 (A D and S W), keys.boost (Shift, 0 to 1), keys.up (Space),
  keys.down (C), keys.held('KeyE'), keys.pressed('KeyE').
- Helpers: steer(most) turns it by keys and look. drift(angle, side) turns its front away from the way it goes.
  drive({ speed, boost, push, coast, brake, back, gas }) pushes it along its front. grip(hold) has sideways
  speed fade. Also clamp(value, low, high), lerp(from, to, part), damp(from, to, rate, dt),
  smooth(value, low, high), rad(degrees), wrap(angle).

The page keeps the walls and the top speed, ${FASTEST} m/s. Blocks are solid to a mount: people get off to go in. There is no network, no storage and no page in there. A ride that throws, or does
not answer for a while, is stopped and says why.
`;

export const mountWorkflow = `Edit mount.json and ride.js. Keep Lobby open: each save is ridden at once.
After a save wait for a fresh time in mount-status.txt. REJECTED says which file is wrong and why:
of mount.json the last good one stays in use, and a ride.js that fails is stopped. On OK look at
mount-front.png, mount-side.png and mount-back.png, which show it at rest without its rider.
An error that comes up only while they ride is written there too.`;

export const mountGuide = `# Make a Lobby mount\n\n${mountWorkflow}\n\n${mountFormat}`;

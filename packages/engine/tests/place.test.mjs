// Where a block goes (packages/engine/extras/block/BlockPlace.ts): the best corner is held against a search of every corner there
// is, and against the rules of a box as shared/proto writes them.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const {
  BLOCK_GAP_M, BLOCK_MARGIN_M, CELL_SIZE_M, DISTRICT_SIZE_M, LOOK_FARTHEST_M, MAX_SIDE_CENTRAL_M, MAX_SIDE_M, START_CLEAR_M,
  bestCorner, clearIn, clearOf, districtSpan, inDistrict, inView, laneBetween, lookAt, middleOf, mostSideAt, rulesAt, sideFacingStart, wholeDistrict,
} = await import('../extras/block/BlockPlace.ts');

/** Numbers from 0 to 1 that are the same in every run. */
function random(seed) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** Whether a node can grant this box, by `BlockBounds::check`: whole metres, 12 m inside one district, and no side over 60 m in the four around the start. */
function granted([x, z, width, depth]) {
  const into = (start) => ((start % 256) + 256) % 256;
  const fits = (start, side) => Number.isInteger(start) && into(start) >= 12 && into(start) + side <= 244;
  const central = [x, z].every((start) => start >= -256 && start < 256);
  return fits(x, width) && fits(z, depth) && (!central || Math.max(width, depth) <= 60);
}

/** How far the start of the world is from a box: 0 in it. */
const fromStart = ([x, z, width, depth]) => Math.hypot(Math.max(x, -(x + width), 0), Math.max(z, -(z + depth), 0));

/**
 * The best corner found by looking at every one in the district of the wanted point and those `districts` around it, by
 * the rules of the doc comment: two for a block too large for the districts around the start, and one for any other.
 */
function everyCorner([width, depth], near, taken, districts = Math.max(width, depth) > 60 ? 2 : 1) {
  const [homeX, homeZ] = near.map((place) => Math.floor(place / 256) * 256);
  let best;
  for (let z = homeZ - 256 * districts; z < homeZ + 256 * (districts + 1); z++) {
    for (let x = homeX - 256 * districts; x < homeX + 256 * (districts + 1); x++) {
      // The lowest z comes first and then the lowest x, so only what is nearer takes the place of the best.
      const far = (x + width / 2 - near[0]) ** 2 + (z + depth / 2 - near[1]) ** 2;
      if (best && far >= best.far) continue;
      const box = [x, z, width, depth];
      if (granted(box) && fromStart(box) >= START_CLEAR_M && taken.every((other) => clearOf(box, other))) best = { x, z, far };
    }
  }
  return [best.x, best.z];
}

test('the rules of a box are those of the protocol, and the view is the one a node has', () => {
  const proto = readFileSync(new URL('../../../shared/proto/src/lib.rs', import.meta.url), 'utf8');
  const said = (name) => Number(new RegExp(`pub const ${name}: \\w+ = (\\d+)`).exec(proto)?.[1]);
  assert.deepEqual(
    [DISTRICT_SIZE_M, CELL_SIZE_M, BLOCK_MARGIN_M, BLOCK_GAP_M, MAX_SIDE_CENTRAL_M],
    ['DISTRICT_SIZE_M', 'CELL_SIZE_M', 'BLOCK_MARGIN_M', 'BLOCK_GAP_M', 'BLOCK_MAX_SIDE_CENTRAL_M'].map(said),
  );
  assert.equal(MAX_SIDE_M, DISTRICT_SIZE_M - 2 * BLOCK_MARGIN_M);
  for (const box of [[12, 12, 60, 60], [-244, -244, 60, 60], [256 + 12, 12, 232, 232], [-512 + 12, 300, 1, 1]]) assert.ok(granted(box) && inDistrict(box), String(box));
  for (const box of [[11, 12, 8, 8], [12, 12, 61, 8], [256 + 12, 12, 233, 8], [-12, 20, 8, 8], [200, 12, 50, 8], [12.5, 12, 8, 8]]) {
    assert.ok(!granted(box) && !inDistrict(box), String(box));
  }
  const node = readFileSync(new URL('../../../apps/node/core/src/lib.rs', import.meta.url), 'utf8');
  const cells = Number(/block_view_cells: (\d+),/.exec(node)?.[1]);
  assert.ok(inView([1, 1], [cells * 64 + 2, -cells * 64 + 2, 8, 8]));
  assert.ok(!inView([1, 1], [(cells + 1) * 64 + 2, 2, 8, 8]) && !inView([1, 1], [2, -(cells + 1) * 64 + 2, 8, 8]));
  // A large block is told of from every cell it reaches into, and as far from each.
  const large = [(cells + 1) * 64 + 2, 2, 200, 8];
  assert.ok(inView([(cells + 1) * 64 + 200 + cells * 64, 1], large) && !inView([(cells + 1) * 64 + 200 + (cells + 1) * 64, 1], large));
  assert.ok(inView([1, 1], [-200, -8, 260, 8]) && inView([1, 1], [-200, -64 * cells + 2, 260, 8]));
  assert.ok(!inView([1, 1], [-200, -64 * cells - 8, 260, 8]));
  // Whoever is sent to look at a block stands where the block shows itself, with a metre to spare.
  const client = readFileSync(new URL('../../network/client-core/src/lib.rs', import.meta.url), 'utf8');
  assert.equal(LOOK_FARTHEST_M, Number(/visit_enter_m: ([\d.]+),/.exec(client)?.[1]) - 1);
});

test('two boxes are clear of each other with 10 m between them along x or along z', () => {
  const box = [10, 10, 8, 8];
  for (const [other, clear] of [
    [[28, 10, 8, 8], true], [[27, 10, 8, 8], false], [[-8, 10, 8, 8], true], [[-7, 10, 8, 8], false],
    [[10, 28, 8, 8], true], [[10, 27, 8, 8], false], [[27, 27, 8, 8], false], [[28, 27, 8, 8], true], [[12, 12, 1, 1], false], [box, false],
  ]) {
    assert.equal(clearOf(box, other), clear, String(other));
    assert.equal(clearOf(other, box), clear, String(other));
  }
});

test('in an empty world a block stands beside the start, in front of whoever arrives, and off the clear ground', () => {
  // The start is where two avenues cross, so the nearest ground is across one of them, and in front.
  assert.deepEqual(bestCorner([8, 8], [0, 0], []), [-20, -20]);
  for (const size of [[1, 1], [8, 8], [16, 5], [40, 40], [60, 60], [60, 1], [61, 8], [232, 232]]) {
    const corner = bestCorner(size, [0, 0], []);
    assert.ok(granted([...corner, ...size]), `${size} at ${corner}`);
    assert.ok(fromStart([...corner, ...size]) >= START_CLEAR_M, `${size} at ${corner}`);
    assert.deepEqual(corner, everyCorner(size, [0, 0], []));
  }
  // Away from the start the block's middle is on the point, or as near as whole metres and its district allow.
  assert.deepEqual(bestCorner([8, 6], [400, -30], []), [396, -33]);
  assert.deepEqual(bestCorner([7, 7], [400.5, -30.5], []), [397, -34]);
  assert.deepEqual(bestCorner([8, 8], [512, 512.2], []), [492, 524], 'the avenue keeps it off along both, and x is a tie');
  assert.deepEqual(bestCorner([8, 8], [-90_000, 90_000], []), [-90_004, 89_996]);
  // One larger than the start allows goes to the nearest district that is not around it.
  assert.deepEqual(bestCorner([100, 100], [0, 0], []), everyCorner([100, 100], [0, 0], []));
  assert.ok(bestCorner([100, 100], [0, 0], []).some((start) => start < -256 || start >= 256));
});

test('the best corner is the best of every corner there is', () => {
  const next = random(7);
  const whole = (low, high) => low + Math.floor(next() * (high - low + 1));
  for (let round = 0; round < 60; round++) {
    // A neighbourhood as it comes to be: blocks of every size, each where a node could have granted it.
    const taken = [];
    const middle = [whole(-400, 400), whole(-400, 400)];
    for (let tries = whole(0, 200); tries > 0; tries--) {
      const box = [middle[0] + whole(-200, 200), middle[1] + whole(-200, 200), whole(1, 60), whole(1, 60), 5];
      if (granted(box) && taken.every((other) => clearOf(box, other))) taken.push(box);
    }
    const size = round % 10 === 0 ? [60, 60] : round % 10 === 1 ? [whole(61, 160), whole(1, 160)] : [whole(1, 40), whole(1, 40)];
    const near = round % 3 === 0 ? [0, 0] : [middle[0] + next() * 40, middle[1] - next() * 40];
    const corner = bestCorner(size, near, taken);
    assert.deepEqual(corner, everyCorner(size, near, taken), `round ${round}: ${size} near ${near}, ${JSON.stringify(taken)}`);
    // It is the ground that counts, not the order it is told in.
    assert.deepEqual(bestCorner(size, near, new Set(taken.reverse())), corner);
  }
});

test('a block that finds its place keeps a lane to its neighbours, and two districts are an avenue apart', () => {
  assert.deepEqual(bestCorner([8, 8], [384, 64], [[370, 60, 8, 8]]), [388, 60]);
  assert.ok(clearOf([388, 60, 8, 8], [370, 60, 8, 8]) && !clearOf([387, 60, 8, 8], [370, 60, 8, 8]));
  // Near the line between two districts the margins keep it, and nothing across the line is in the way.
  assert.deepEqual(bestCorner([20, 20], [512, 80], [[480, 70, 20, 20]]), [524, 70]);
});

test('there is always a place, and with hundreds of blocks around it is found at once', () => {
  const next = random(11);
  const taken = [];
  const began = performance.now();
  let longest = 0;
  for (let count = 0; count < 600; count++) {
    const large = next() < 0.1;
    const size = large ? [60 + Math.floor(next() * 170), 60 + Math.floor(next() * 170)] : [6 + Math.floor(next() * 30), 6 + Math.floor(next() * 30)];
    const asked = performance.now();
    const corner = bestCorner(size, [0, 0], taken);
    longest = Math.max(longest, performance.now() - asked);
    const box = [...corner, ...size, 5];
    assert.ok(granted(box) && fromStart(box) >= START_CLEAR_M, String(box));
    assert.ok(taken.every((other) => clearOf(box, other)), String(box));
    taken.push(box);
  }
  const spent = performance.now() - began;
  console.log(`600 blocks placed one after the other in ${Math.round(spent)} ms, the slowest in ${longest.toFixed(1)} ms`);
  assert.ok(spent < 20_000, `${spent} ms for 600 blocks`);
  // Districts that are shut are passed over, however many lie around the point.
  const shut = [];
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) shut.push(wholeDistrict([x * 256 + 12, z * 256 + 12, 1, 1]));
  const [x, z] = bestCorner([8, 8], [30, 30], shut);
  assert.ok(Math.max(Math.abs(Math.floor(x / 256)), Math.abs(Math.floor(z / 256))) === 5, `${x},${z}`);
});

test('a size no block has and a point that is none are refused', () => {
  for (const size of [[0, 8], [8, 233], [8.5, 8], [NaN, 8], [-1, 8]]) assert.throws(() => bestCorner(size, [0, 0], []), /no block is/);
  for (const near of [[NaN, 0], [0, Infinity]]) assert.throws(() => bestCorner([8, 8], near, []), /not a place/);
});

test('a district that is shut is that district whole and no other', () => {
  assert.deepEqual(wholeDistrict([-10, 270, 8, 8]), [-244, 268, 232, 232, 1]);
  assert.ok(inDistrict(wholeDistrict([300, 270, 8, 8])));
  assert.ok(clearOf(wholeDistrict([-10, 270, 8, 8]), wholeDistrict([2, 270, 8, 8])));
});

test('the side that faces the start is the one seen from there, and somebody is put in front of it and looks at it', () => {
  for (const [box, side, look] of [
    [[-4, -20, 8, 8, 5], '+z', [0, -5, 0]],
    [[-4, 12, 8, 8, 5], '-z', [0, 5, 180]],
    [[-20, -4, 8, 8, 5], '+x', [-5, 0, 90]],
    [[12, -4, 8, 8, 5], '-x', [5, 0, -90]],
    // On a corner the side that is farther from the start is the one seen squarely, and of two equal ones it is the one along z.
    [[20, -60, 8, 8, 5], '+z', [24, -45, 0]],
    [[60, -30, 8, 8, 5], '-x', [53, -26, -90]],
    [[20, 20, 8, 8, 5], '-z', [24, 13, 180]],
  ]) {
    assert.equal(sideFacingStart(box), side, String(box));
    assert.deepEqual(lookAt(box, side, []), look, String(box));
    // Looking along the yaw (0 is along -z, a positive one turned left) one sees the middle of the block.
    const [x, z, yaw] = look;
    const [toX, toZ] = [-Math.sin((yaw * Math.PI) / 180), -Math.cos((yaw * Math.PI) / 180)];
    const [middleX, middleZ] = middleOf(box);
    const far = Math.hypot(middleX - x, middleZ - z);
    assert.ok(Math.abs(x + toX * far - middleX) < 1e-9 && Math.abs(z + toZ * far - middleZ) < 1e-9, String(box));
  }
});

test('whoever looks at a block is near enough to see what is in it however large it is, and never in another block', () => {
  assert.deepEqual(lookAt([-30, -100, 60, 60, 64], '+z', []), [0, -33, 0]);
  // A block 10 m in front leaves the whole of it.
  assert.deepEqual(lookAt([2, -60, 8, 8, 5], '+z', [[2, -42, 8, 8, 5]]), [6, -45, 0]);
  // One 4 m in front, by ground from before there were lanes, leaves 3 m to stand in.
  assert.deepEqual(lookAt([2, -60, 8, 8, 5], '+z', [[2, -48, 8, 8, 5]]), [6, -49, 0]);
  const next = random(3);
  const whole = (low, high) => low + Math.floor(next() * (high - low + 1));
  const taken = [];
  for (let count = 0; count < 120; count++) {
    const size = [whole(2, 20), whole(2, 20)];
    taken.push([...bestCorner(size, [0, 0], taken), ...size, whole(2, 30)]);
  }
  for (const box of taken) {
    const [x, z] = lookAt(box, sideFacingStart(box), taken);
    assert.ok(taken.every((other) => x < other[0] || x > other[0] + other[2] || z < other[1] || z > other[1] + other[3]), `${x},${z} in front of ${box}`);
    const off = Math.hypot(Math.max(box[0] - x, x - box[0] - box[2], 0), Math.max(box[1] - z, z - box[1] - box[3], 0));
    assert.ok(off >= 3 && off <= LOOK_FARTHEST_M, `${off} m before ${box}`);
  }
});

// ---- areas ----

/**
 * Two areas with rules of their own, beside open ground: `wide` keeps blocks 4 m from its avenues and 30 m from each
 * other and lets a side be 248 m, `tight` keeps them 40 m from its avenues and 6 m from each other and lets a side be
 * 100 m. Both are next to the four districts at the start, and to each other's open neighbours.
 */
const AREAS = [
  { name: 'wide', districts: [1, -1, 2, 1], nodes: ['11'.repeat(32)], rules: { margin: 4, gap: 30, maxSide: 248 } },
  { name: 'tight', districts: [-3, -2, -2, 0], nodes: ['22'.repeat(32)], rules: { margin: 40, gap: 6, maxSide: 100 } },
];

/** The rules of the district at these numbers, as `World::rules_at` of shared/proto has them, written out again. */
function rulesThere(x, z) {
  const area = AREAS.find(({ districts: [x0, z0, x1, z1] }) => x >= x0 && x <= x1 && z >= z0 && z <= z1);
  return area?.rules ?? { margin: 12, gap: 10, maxSide: 232 };
}

/** Whether a node of a world with `AREAS` grants this box by itself, by `World::check`. */
function grantedIn([x, z, width, depth]) {
  const [districtX, districtZ] = [Math.floor(x / 256), Math.floor(z / 256)];
  const { margin, maxSide } = rulesThere(districtX, districtZ);
  const into = (start) => ((start % 256) + 256) % 256;
  const fits = (start, side) => Number.isInteger(start) && into(start) >= margin && into(start) + side <= 256 - margin;
  const central = [districtX, districtZ].every((number) => number >= -1 && number <= 0);
  return fits(x, width) && fits(z, depth) && Math.max(width, depth) <= (central ? 60 : maxSide);
}

/** Whether a node of that world lets two blocks stand as they do, by `World::clear`: in two districts always, and in one with its gap between them. */
function clearThere(one, other) {
  const district = (box) => [Math.floor(box[0] / 256), Math.floor(box[1] / 256)].join();
  if (district(one) !== district(other)) return true;
  return clearOf(one, other, rulesThere(...district(one).split(',').map(Number)).gap);
}

/** The best corner by looking at every one in the district of the wanted point and the two rings of districts around it. */
function everyCornerIn([width, depth], near, taken) {
  const [homeX, homeZ] = near.map((place) => Math.floor(place / 256) * 256);
  let best;
  for (let z = homeZ - 512; z < homeZ + 768; z++) {
    for (let x = homeX - 512; x < homeX + 768; x++) {
      const far = (x + width / 2 - near[0]) ** 2 + (z + depth / 2 - near[1]) ** 2;
      if (best && far >= best.far) continue;
      const box = [x, z, width, depth];
      if (grantedIn(box) && fromStart(box) >= START_CLEAR_M && taken.every((other) => clearThere(box, other))) best = { x, z, far };
    }
  }
  return [best.x, best.z];
}

test('in an area a block keeps the area\'s margin, gap and longest side, and on open ground the open ones', () => {
  assert.deepEqual(rulesAt(300, 0, AREAS), AREAS[0].rules);
  assert.deepEqual(rulesAt(-700, -300, AREAS), AREAS[1].rules);
  assert.deepEqual(rulesAt(800, 0, AREAS), { margin: 12, gap: 10, maxSide: 232 });
  assert.deepEqual(rulesAt(300, 0), { margin: 12, gap: 10, maxSide: 232 }, 'a world without areas is open ground everywhere');
  assert.deepEqual(districtSpan(300, 4), [260, 508]);
  assert.deepEqual([mostSideAt(300, 0, AREAS), mostSideAt(-700, -300, AREAS), mostSideAt(10, 10, AREAS), mostSideAt(800, 0, AREAS)], [248, 100, 60, 232]);
  for (const [box, wide, open] of [
    [[260, 4, 248, 248], true, false], [[259, 4, 8, 8], false, false], [[260, 4, 249, 8], false, false], [[268, 12, 232, 232], true, true],
    [[-728, -472, 100, 100], true, true], [[-728, -472, 101, 100], false, true], [[-729, -472, 10, 10], false, true],
    [[-756, -500, 10, 10], false, true], [[12, 12, 60, 60], true, true], [[12, 12, 61, 8], false, false],
  ]) {
    assert.equal(inDistrict(box, AREAS), wide, `${box} in the world of areas`);
    assert.equal(grantedIn(box), wide, `${box} by the node's rule`);
    assert.equal(inDistrict(box), open, `${box} on open ground`);
  }
  // The lane is the district's gap in one district, and nothing a node asks for between two districts.
  assert.equal(laneBetween([300, 10, 8, 8], [330, 10, 8, 8], AREAS), 30);
  assert.ok(!clearIn([300, 10, 8, 8], [330, 10, 8, 8], AREAS) && clearIn([300, 10, 8, 8], [338, 10, 8, 8], AREAS));
  assert.equal(laneBetween([-700, -300, 8, 8], [-690, -300, 8, 8], AREAS), 6);
  // Blocks at the margins of two districts across an avenue of 8 m are clear of each other.
  assert.ok(clearIn([500, 10, 8, 8], [516, 10, 8, 8], AREAS) && clearIn([516, 10, 8, 8], [500, 10, 8, 8], AREAS) && !clearIn([501, 10, 8, 8], [516, 10, 8, 8], AREAS));
  assert.equal(laneBetween([500, 10, 8, 8], [780, 10, 8, 8], AREAS), 10, 'from the wide area to open ground: 4 + 12 is more than a lane');
  // A whole district shut is the area's ground, and a block of the largest size it allows fits nowhere else in it.
  assert.deepEqual(wholeDistrict([300, 10, 8, 8], AREAS), [260, 4, 248, 248, 1]);
  assert.deepEqual(wholeDistrict([-700, -300, 8, 8], AREAS), [-728, -472, 176, 176, 1]);
  // A side only an area allows is found there, and one that no district allows is none.
  assert.ok(grantedIn([...bestCorner([240, 240], [0, 0], [], AREAS), 240, 240]));
  assert.throws(() => bestCorner([249, 8], [0, 0], [], AREAS), /no block is/);
  assert.throws(() => bestCorner([240, 8], [0, 0], []), /no block is/);
});

test('in a world of areas the best corner is the best of every corner there is, by the rules a node goes by', () => {
  const next = random(17);
  const whole = (low, high) => low + Math.floor(next() * (high - low + 1));
  for (let round = 0; round < 40; round++) {
    // Around the edges of the two areas, with blocks as nodes of that world grant them.
    const middle = [[256, 0], [512, -256], [-512, -256], [-768, 0], [0, 0], [768, 256]][round % 6].map((place) => place + whole(-60, 60));
    const taken = [];
    for (let tries = whole(0, 250); tries > 0; tries--) {
      const box = [middle[0] + whole(-300, 300), middle[1] + whole(-300, 300), whole(1, 60), whole(1, 60), 5];
      if (grantedIn(box) && taken.every((other) => clearThere(box, other))) taken.push(box);
    }
    const size = round % 8 === 0 ? [whole(101, 160), whole(1, 120)] : round % 8 === 1 ? [whole(40, 100), whole(40, 100)] : [whole(1, 40), whole(1, 40)];
    const near = [middle[0] + next() * 60 - 30, middle[1] + next() * 60 - 30];
    const corner = bestCorner(size, near, taken, AREAS);
    assert.deepEqual(corner, everyCornerIn(size, near, taken), `round ${round}: ${size} near ${near}, ${JSON.stringify(taken)}`);
    const box = [...corner, ...size];
    assert.ok(inDistrict(box, AREAS) && taken.every((other) => clearIn(box, other, AREAS)));
  }
});

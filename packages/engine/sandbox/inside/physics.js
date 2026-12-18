// The physics of a block's program: a PhysX world of the program's own, which the program steps,
// queries and draws from (PHYSICS in ../../program.d.ts). One world for each copy of the program that
// calls `physics.start()`: in a visitor's sandbox worker and in the host half's caged process. It never
// crosses the wall, and no copy's world is another's.
//
// A classic script, like its neighbours, and the same text at both ends: the worker evaluates it
// (./boot.js), and so does the host's child process. It imports nothing, reads no file, makes no code
// from strings, and touches nothing of a document. It leaves one function behind:
//
//   __mv_physics(P, { THREE, scene, role, log }) -> { physics, isDynamicObject, close, counts }
//
// `P` is a PhysX module (physx-js-webidl) that this copy instantiated and nobody else uses: its one
// foundation is made here. `THREE` is three's core, `scene` the program's scene, `role` 'visitor' or
// 'host', and `log(level, text)` the program's log.
//
// - `physics` is the contract's `physics` without `ready`: `start(options)` (gravity, ground), `body`,
//   `joint`, `step`, `raycast`, `sweep`, `overlap` and `gravity`. ./mv.js hands its names on once
//   `start` has been awaited. Nothing needs calling per frame: the program steps its world itself.
// - `isDynamicObject(object)` says whether a dynamic body of this world moves the object (it, or its
//   nearest ancestor that is bound to a body, is bound to a dynamic one). The scene writer leaves such
//   an object out of what is solid to people.
// - `close()` frees everything native, and `counts()` gives how many actors, shapes, joints and meshes
//   the world holds, for tests.
//
// THE WORLD. Poses are in the block's frame, which is the scene's world frame. Bodies, shapes and joints
// are handles with small whole ids, counted from 1 in this copy; no PhysX object is ever handed out. A
// handle's natives are freed by its `remove()`, and its calls throw after that.
//
// LAYERS AND MASKS. A shape is on one of 16 layers and has a mask of the layers it meets. Two shapes
// meet only if each one's mask has the other's layer. Its simulation filter data is
// { word0: its layer's bit, word1: its mask, word2: what kind of shape it is (KIND below) }, and a
// filter shader of our own decides every pair from that: masks, triggers, the ground and the drawn
// solids, and which pairs report. Queries filter on the query data: word0 holds a solid shape's layer
// bit and word1 a trigger's, so a query's mask goes in word0, and in word1 too when it asks for
// triggers.
//
// DRAWN SOLIDS. At each step (and before the first query, if no step came yet) the scene is walked,
// and every object that is solid by the rule people walk by (`solidOf` below; the page is told the same
// with each object) is a static body of the world, kinematic once it moves, until it is gone. Their
// triangles are cooked once for each geometry and version, and drawn at the object's scale. An object
// bound to a body, and everything under it, is that body's and no drawn solid.
//
// STEPPING. `step(dt)` takes 0 to 0.1 s and runs it in equal substeps of at most 1/60 s. Kinematic
// targets are spread over the substeps, so a moving platform carries what stands on it smoothly. What
// PhysX reports while it steps is turned into events at once, into objects kept for the next step,
// and the program reads them after the step has returned: nothing it does runs inside PhysX.
self.__mv_physics = (function () {
  'use strict';

  /** One foundation, SDK and cooking parameters for each PhysX module, however many worlds are made of it. */
  const MODULES = new WeakMap();

  const SUBSTEP = 1 / 60;
  const MAX_DT = 0.1;
  /** The page's limits on what is solid to people (LIMITS in ../wire.ts): beyond them a drawn object is passable to the program's world too. */
  const MAX_SOLIDS = 4096;
  const MAX_SOLID_TRIANGLES = 300_000;
  const MAX_BELT = 20;
  /** Metres a second: what meets something slower does not bounce. */
  const BOUNCE_BELOW = 0.5;
  /**
   * Metres: how near two shapes come before PhysX begins on their contact. Near enough that a small thing that
   * comes fast is in touch when it is met, and bounces as its restitution says.
   */
  const CONTACT_OFFSET = 0.005;
  const ALL = 0xffff;
  /** What a shape is, in word2 of its simulation filter data. */
  const KIND = { GROUND: 1, DRAWN: 2, BELT: 4, CCD: 8 };
  /** The most contact points read of one pair as it begins to touch. */
  const POINTS = 16;
  const KINDS = ['static', 'kinematic', 'dynamic'];
  const JOINTS = ['fixed', 'hinge', 'ball', 'slider', 'rope', 'spring'];

  return function (P, deps) {
    const { THREE, scene } = deps;
    const log = typeof deps.log === 'function' ? deps.log : () => {};
    const E = enums(P);
    const { sdk, cooking } = moduleOf(P);
    const helpers = P.NativeArrayHelpers.prototype;
    const ext = P.PxRigidBodyExt.prototype;

    // ---- scratch: made once, used by every call ----

    const pv = new P.PxVec3(0, 0, 0);
    const pv2 = new P.PxVec3(0, 0, 0);
    const pose = new P.PxTransform(E.identity);
    const pose2 = new P.PxTransform(E.identity);
    const filter = new P.PxFilterData(0, 0, 0, 0);
    const query = new P.PxQueryFilterData();
    const noBlock = new P.PxQueryFlags(E.qStatic | E.qDynamic | E.qNoBlock);
    query.flags = noBlock;
    const rayFlags = new P.PxHitFlags(E.hDefault | E.hBothSides);
    const sweepFlags = new P.PxHitFlags(E.hDefault);
    const rays = new P.PxRaycastResult();
    const sweeps = new P.PxSweepResult();
    const overlaps = new P.PxOverlapResult();
    const points = new P.PxArray_PxContactPairPoint(POINTS);
    const doubleSided = new P.PxMeshGeometryFlags(E.mDoubleSided);
    const unitQuat = new P.PxQuat(0, 0, 0, 1);
    const typeFlags = new P.PxActorTypeFlags(E.aStatic | E.aDynamic);
    const owned = [pv, pv2, pose, pose2, filter, query, noBlock, rayFlags, sweepFlags, rays, sweeps, overlaps, points, doubleSided, unitQuat, typeFlags];

    const v3 = new THREE.Vector3();
    const v3b = new THREE.Vector3();
    const v3c = new THREE.Vector3();
    const q4 = new THREE.Quaternion();
    const q4b = new THREE.Quaternion();
    const m4 = new THREE.Matrix4();
    const m4b = new THREE.Matrix4();
    const m4c = new THREE.Matrix4();
    const X = new THREE.Vector3(1, 0, 0);
    /** A capsule of PhysX lies along x; ours stand along y. */
    const UPRIGHT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);

    // ---- the scene of the world ----

    const shader = new P.PassThroughFilterShaderImpl();
    const shaderOut = P.wrapPointer(P.getPointer(shader), P.PassThroughFilterShader);
    shader.filterShader = pairOf;
    const callbacks = new P.PxSimulationEventCallbackImpl();
    callbacks.onContact = onContact;
    callbacks.onTrigger = onTrigger;
    callbacks.onConstraintBreak = () => { broke = true; };
    callbacks.onWake = onWake;
    callbacks.onSleep = () => {};
    const dispatcher = P.DefaultCpuDispatcherCreate(0);
    const pxScene = (() => {
      const desc = new P.PxSceneDesc(sdk.getTolerancesScale());
      pv.x = 0; pv.y = -9.81; pv.z = 0;
      desc.gravity = pv;
      desc.cpuDispatcher = dispatcher;
      P.setupPassThroughFilterShader(desc, shader);
      // Kinematic and static pairs come to the shader too, so that a kinematic body walks into a still trigger.
      desc.staticKineFilteringMode = E.keep;
      desc.kineKineFilteringMode = E.keep;
      desc.simulationEventCallback = callbacks;
      desc.solverType = E.tgs;
      desc.flags.raise(E.sceneCcd);
      const made = sdk.createScene(desc);
      P.destroy(desc);
      // What meets something slower than this does not bounce, whatever its restitution (the contract's PHYSICS):
      // low enough for a light ball on a table, high enough that what lies still does not shiver.
      made.setBounceThresholdVelocity(BOUNCE_BELOW);
      return made;
    })();

    /** Materials by friction and restitution. */
    const materials = new Map();
    /** What each native shape is to the world, by its pointer: { handle, body, drawn, ground, trigger, shape }. */
    const shapesByPtr = new Map();
    /** Bodies by the pointer of their actor, for what PhysX reports. */
    const bodiesByActor = new Map();
    /** Every body that is not removed. */
    const bodies = new Set();
    /** The body each bound object is bound to. */
    const bound = new Map();
    /** Bodies bound to an object that have no shape yet: they take the object's drawn geometry at the next step or query. */
    const unshaped = new Set();
    /** Dynamic bodies that may be awake: their poses are read after each step, and those found asleep leave. */
    const awake = new Set();
    /** Kinematic bodies and drawn solids that have a target for this step. */
    const moving = new Set();
    /** Every kinematic body. */
    const kinematics = new Set();
    /** Joints by the pointer of their constraint; joints that can break. */
    const joints = new Set();
    /** Drawn solids by their object. */
    const drawn = new Map();
    /** Cooked triangle meshes of drawn solids, by geometry: { stamp, mesh, refs, triangles }. */
    const cooked = new Map();
    /** Triggers and what is inside each: trigger record -> Set of other records. */
    const inside = new Map();
    /** Dynamic bodies that touch a belt: body record -> Map(drawn record -> normal [x, y, z]). */
    const belts = new Map();

    let ground = null;
    let ids = { body: 0, shape: 0, joint: 0 };
    let walked = false;
    let closed = false;
    let broke = false;
    /** The substep running, so that a contact knows whose velocities were taken before it. */
    let substep = 0;
    let said = new Set();

    /** The events of the last step: the array, and the objects in it, are used again by the next. */
    const events = [];
    /** Events that came of removals between steps, handed out by the next step. */
    const pending = [];
    const pools = { contact: [], enter: [], broke: [] };
    const used = { contact: 0, enter: 0, broke: 0 };

    // ------------------------------------------------------------------------------------------
    // Arguments
    // ------------------------------------------------------------------------------------------

    function finite(n, what) {
      if (typeof n !== 'number' || !Number.isFinite(n)) throw new TypeError(`${what} must be a finite number`);
      return n;
    }
    function positive(n, what) {
      if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) throw new TypeError(`${what} must be a finite number above 0`);
      return n;
    }
    function nonNegative(n, what) {
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw new TypeError(`${what} must be a finite number, 0 or more`);
      return n;
    }
    /** [x, y, z] or anything with x, y and z, as a new array. */
    function vec(v, what) {
      let x, y, z;
      if (v !== null && typeof v === 'object') {
        if (typeof v.length === 'number') { x = v[0]; y = v[1]; z = v[2]; } else { x = v.x; y = v.y; z = v.z; }
      }
      if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw new TypeError(`${what} must be [x, y, z] of finite numbers, or a Vector3`);
      }
      return [x, y, z];
    }
    /** [x, y, z, w] or anything with x, y, z and w, as a new normalized array. */
    function quat(q, what) {
      let x, y, z, w;
      if (q !== null && typeof q === 'object') {
        if (typeof q.length === 'number') { x = q[0]; y = q[1]; z = q[2]; w = q[3]; } else { x = q.x; y = q.y; z = q.z; w = q.w; }
      }
      const length = Math.hypot(x, y, z, w);
      if (![x, y, z, w].every((n) => typeof n === 'number' && Number.isFinite(n)) || !(length > 1e-9)) {
        throw new TypeError(`${what} must be a quaternion [x, y, z, w] of finite numbers, not all 0, or a Quaternion`);
      }
      return [x / length, y / length, z / length, w / length];
    }
    function direction(v, what) {
      const d = vec(v, what);
      const length = Math.hypot(d[0], d[1], d[2]);
      if (!(length > 1e-9)) throw new TypeError(`${what} must not be [0, 0, 0]`);
      return [d[0] / length, d[1] / length, d[2] / length];
    }
    /** An options object: undefined is {}, and a name it does not know throws. */
    function optionsOf(given, what, known) {
      if (given === undefined || given === null) return {};
      if (typeof given !== 'object') throw new TypeError(`${what}: the options must be an object`);
      for (const key of Object.keys(given)) if (!known.includes(key)) throw new TypeError(`${what}: there is no option '${key}' (there are ${known.join(', ')})`);
      return given;
    }
    function layerOf(n, what) {
      if (n === undefined) return 1;
      if (!Number.isInteger(n) || n < 0 || n > 15) throw new TypeError(`${what} must be a whole number from 0 to 15`);
      return 1 << n;
    }
    function maskOf(n, what) {
      if (n === undefined) return ALL;
      if (!Number.isInteger(n) || n < 0 || n > ALL) throw new TypeError(`${what} must be a whole number from 0 to 0xffff, a bit for each layer`);
      return n;
    }
    function objectOf(o, what) {
      if (o === null || typeof o !== 'object' || o.isObject3D !== true) throw new TypeError(`${what} must be an Object3D`);
      return o;
    }
    function bodyOf(b, what) {
      const record = b instanceof Body ? Body.record(b) : null;
      if (record === null) throw new TypeError(`${what} must be a body of physics.body()`);
      if (record.removed) throw new TypeError(`${what}: body ${record.id} was removed`);
      return record;
    }
    function once(text) {
      if (said.has(text)) return;
      said.add(text);
      log(1, `physics: ${text}`);
    }

    // ------------------------------------------------------------------------------------------
    // Natives
    // ------------------------------------------------------------------------------------------

    function setPose(target, p, q) {
      target.p.x = p[0]; target.p.y = p[1]; target.p.z = p[2];
      target.q.x = q[0]; target.q.y = q[1]; target.q.z = q[2]; target.q.w = q[3];
      return target;
    }
    function setVec(target, x, y, z) { target.x = x; target.y = y; target.z = z; return target; }

    function material(friction, restitution) {
      const key = `${friction}:${restitution}`;
      let made = materials.get(key);
      if (made === undefined) {
        made = sdk.createMaterial(friction, friction, restitution);
        materials.set(key, made);
      }
      return made;
    }

    /**
     * What a belt is made of: without friction, whatever touches it, so that its pull alone (`carry`) says how
     * what lies on it moves along it.
     */
    function beltMaterial() {
      let made = materials.get('belt');
      if (made === undefined) {
        made = sdk.createMaterial(0, 0, 0);
        made.setFrictionCombineMode(E.combineMin);
        materials.set('belt', made);
      }
      return made;
    }

    /**
     * A shape of `geometry`, with its filter data, posed at `local` ([p, q]) on its actor, and its record. The
     * actor holds the shape once it is attached: the shape is released here, and goes with its actor.
     */
    function makeShape(actor, geometry, mat, trigger, layer, mask, kind, local, record) {
      const flags = new P.PxShapeFlags(trigger ? (E.sTrigger | E.sQuery) : (E.sSimulation | E.sQuery));
      const shape = sdk.createShape(geometry, mat, true, flags);
      shape.setContactOffset(CONTACT_OFFSET);
      P.destroy(flags);
      filter.word0 = layer; filter.word1 = mask; filter.word2 = kind; filter.word3 = 0;
      shape.setSimulationFilterData(filter);
      filter.word0 = trigger ? 0 : layer; filter.word1 = trigger ? layer : 0; filter.word2 = 0;
      shape.setQueryFilterData(filter);
      if (local) shape.setLocalPose(setPose(pose2, local[0], local[1]));
      actor.attachShape(shape);
      shape.release();
      record.shape = shape;
      record.trigger = trigger;
      shapesByPtr.set(shape.ptr, record);
      return shape;
    }

    /** Copies numbers into the module's memory for as long as `use(pointer)` runs. */
    function withMemory(array, use) {
      const pointer = P._webidl_malloc(array.byteLength);
      try {
        const Kind = array.constructor;
        new Kind(P.HEAPU8.buffer, pointer, array.length).set(array);
        return use(pointer);
      } finally {
        P._webidl_free(pointer);
      }
    }

    /** A convex mesh of the hull of `positions` (x, y, z, ...), or null if they make none. */
    function cookConvex(positions) {
      if (positions.length < 12) return null;
      return withMemory(positions, (pointer) => {
        const desc = new P.PxConvexMeshDesc();
        desc.points.count = positions.length / 3;
        desc.points.stride = 12;
        desc.points.data = pointer;
        desc.flags.raise(E.computeConvex);
        const mesh = P.CreateConvexMesh(cooking, desc);
        P.destroy(desc);
        return mesh && mesh.ptr ? mesh : null;
      });
    }

    /** A triangle mesh of `positions` and `indices` (a Uint32Array), or null if they make none. */
    function cookTriangles(positions, indices) {
      if (indices.length < 3 || positions.length < 9) return null;
      return withMemory(positions, (vertices) => withMemory(indices, (triangles) => {
        const desc = new P.PxTriangleMeshDesc();
        desc.points.count = positions.length / 3;
        desc.points.stride = 12;
        desc.points.data = vertices;
        desc.triangles.count = indices.length / 3;
        desc.triangles.stride = 12;
        desc.triangles.data = triangles;
        const mesh = P.CreateTriangleMesh(cooking, desc);
        P.destroy(desc);
        return mesh && mesh.ptr ? mesh : null;
      }));
    }

    // ------------------------------------------------------------------------------------------
    // Geometry of three
    // ------------------------------------------------------------------------------------------

    /** The triangles a geometry draws: { positions, indices } in its own frame, as its draw range has them, or null. */
    function trianglesOf(geometry) {
      const position = geometry && geometry.attributes ? geometry.attributes.position : undefined;
      if (!position || typeof position.count !== 'number' || position.count < 3) return null;
      const positions = new Float32Array(position.count * 3);
      for (let i = 0; i < position.count; i++) {
        positions[i * 3] = position.getX(i); positions[i * 3 + 1] = position.getY(i); positions[i * 3 + 2] = position.getZ(i);
      }
      const range = geometry.drawRange || { start: 0, count: Infinity };
      const index = geometry.index;
      const total = index ? index.count : position.count;
      const start = Math.max(0, Math.floor(range.start));
      const end = Math.min(total, start + Math.max(0, range.count));
      const length = Math.max(0, Math.floor((end - start) / 3) * 3);
      const indices = new Uint32Array(length);
      for (let i = 0; i < length; i++) indices[i] = index ? index.getX(start + i) : start + i;
      for (let i = 0; i < length; i++) if (indices[i] >= position.count) return null;
      return length >= 3 ? { positions, indices } : null;
    }

    /** What a geometry's triangles are now: changes when its positions, index or draw range change. */
    function stampOf(geometry) {
      const position = geometry.attributes.position;
      const index = geometry.index;
      const range = geometry.drawRange || { start: 0, count: 0 };
      return `${position.version}:${position.count}:${index ? `${index.version}:${index.count}` : '-'}:${range.start}:${range.count}`;
    }

    /** How many triangles an object draws, instances counted. */
    function triangleCount(object) {
      const geometry = object.geometry;
      const position = geometry && geometry.attributes ? geometry.attributes.position : undefined;
      if (!position) return 0;
      const range = geometry.drawRange || { start: 0, count: Infinity };
      const total = geometry.index ? geometry.index.count : position.count;
      const count = Math.max(0, Math.min(total - range.start, range.count));
      return Math.floor(count / 3) * (object.isInstancedMesh ? Math.max(0, object.count) : 1);
    }

    /**
     * Calls `each(mesh, matrix)` for every mesh under `root`, and for each instance of an instanced one, with
     * the matrix that takes its geometry into the frame of `root` at root's world scale (root's own place and
     * turn left out). `all`: every mesh; otherwise the visible ones that are not passable.
     */
    function eachMesh(root, all, each) {
      root.updateWorldMatrix(true, true);
      root.matrixWorld.decompose(v3, q4, v3b);
      m4.compose(v3, q4, v3c.set(1, 1, 1)).invert();
      const frame = m4.clone();
      const walk = (object, isRoot) => {
        if (!all && !object.visible) return;
        if (!all && !isRoot && object.userData) {
          if (object.userData.solid === true) { /* solid: kept */ } else if (object.userData.passable === true) return;
        }
        if (object.isMesh && !object.isSkinnedMesh && object.geometry) {
          const matrix = new THREE.Matrix4().multiplyMatrices(frame, object.matrixWorld);
          if (object.isInstancedMesh) {
            for (let i = 0; i < object.count; i++) {
              object.getMatrixAt(i, m4b);
              each(object, new THREE.Matrix4().multiplyMatrices(matrix, m4b));
            }
          } else each(object, matrix);
        }
        for (const child of object.children) walk(child, false);
      };
      walk(root, true);
    }

    /** The points of a geometry put through `matrix`, into `out` (an array of numbers). */
    function pointsInto(out, geometry, matrix) {
      const position = geometry.attributes && geometry.attributes.position;
      if (!position) return;
      for (let i = 0; i < position.count; i++) {
        v3.set(position.getX(i), position.getY(i), position.getZ(i));
        if (matrix) v3.applyMatrix4(matrix);
        out.push(v3.x, v3.y, v3.z);
      }
    }

    /** The triangles of a geometry put through `matrix`, appended to { positions, indices } (arrays of numbers). */
    function trianglesInto(out, geometry, matrix) {
      const made = trianglesOf(geometry);
      if (made === null) return;
      const base = out.positions.length / 3;
      for (let i = 0; i < made.positions.length; i += 3) {
        v3.set(made.positions[i], made.positions[i + 1], made.positions[i + 2]);
        if (matrix) v3.applyMatrix4(matrix);
        out.positions.push(v3.x, v3.y, v3.z);
      }
      for (let i = 0; i < made.indices.length; i++) out.indices.push(base + made.indices[i]);
    }

    // ------------------------------------------------------------------------------------------
    // Which drawn objects are solid
    // ------------------------------------------------------------------------------------------

    /**
     * Calls `each(object)` for every drawn object of the scene that is solid: a visible Mesh or InstancedMesh
     * whose nearest `userData.solid` or `userData.passable` that is true, on it or an ancestor, is `solid`, or,
     * with neither, one that is no SkinnedMesh. Objects bound to a body are left out, with everything under
     * them. It is the rule the scene writer (./remote.js) tells the page by.
     */
    function eachSolid(each) {
      const walk = (object, state) => {
        if (!object.visible || bound.has(object)) return;
        const data = object.userData;
        if (data) {
          if (data.solid === true) state = 1;
          else if (data.passable === true) state = -1;
        }
        if (object.isMesh && (state === 1 || (state === 0 && !object.isSkinnedMesh))) each(object);
        const children = object.children;
        for (let i = 0; i < children.length; i++) walk(children[i], state);
      };
      if (scene && scene.isObject3D) walk(scene, 0);
    }

    /** One number of a belt as the page has it: held to MAX_BELT, and 0 if it is no number. */
    function beltPart(belt, k) {
      const n = belt[k];
      return typeof n === 'number' && Number.isFinite(n) ? Math.max(-MAX_BELT, Math.min(MAX_BELT, n)) : 0;
    }
    /** The belt of a drawn object: its own `userData.belt`, three numbers, as the page has it; null if it is none or all 0. */
    function beltOf(object) {
      const belt = object.userData ? object.userData.belt : undefined;
      if (belt === null || typeof belt !== 'object' || typeof belt.length !== 'number' || belt.length !== 3) return null;
      const made = [beltPart(belt, 0), beltPart(belt, 1), beltPart(belt, 2)];
      return made[0] === 0 && made[1] === 0 && made[2] === 0 ? null : made;
    }

    function isDynamicObject(object) {
      for (let at = object; at; at = at.parent) {
        const record = bound.get(at);
        if (record !== undefined) return record.kind === 'dynamic';
      }
      return false;
    }

    // ------------------------------------------------------------------------------------------
    // Drawn solids in the world
    // ------------------------------------------------------------------------------------------

    /** Takes one more hold on the cooked triangles of a geometry as it is now, cooking them if needed; null if it has none. */
    function cookedOf(geometry) {
      const stamp = stampOf(geometry);
      let entry = cooked.get(geometry);
      if (entry !== undefined && entry.stamp === stamp) { entry.refs += 1; return entry; }
      const made = trianglesOf(geometry);
      const mesh = made && cookTriangles(made.positions, made.indices);
      if (!mesh) return null;
      entry = { geometry, stamp, mesh, refs: 1 };
      cooked.set(geometry, entry);
      return entry;
    }
    function letGo(entry) {
      entry.refs -= 1;
      if (entry.refs > 0) return;
      entry.mesh.release();
      if (cooked.get(entry.geometry) === entry) cooked.delete(entry.geometry);
    }

    /**
     * What a drawn solid's shapes are made of, as numbers: the versions and counts of its geometry's positions and
     * index, its draw range, its instances, and its belt. When one changes, they are made again. Read at every
     * step for every drawn solid, so it makes nothing.
     */
    function signOf(object, into) {
      const geometry = object.geometry;
      const position = geometry.attributes.position, index = geometry.index, range = geometry.drawRange;
      into[0] = position.version; into[1] = position.count;
      into[2] = index ? index.version : -1; into[3] = index ? index.count : -1;
      into[4] = range ? range.start : 0; into[5] = range ? range.count : 0;
      into[6] = object.isInstancedMesh ? object.instanceMatrix.version : -1; into[7] = object.isInstancedMesh ? object.count : -1;
      const belt = object.userData ? object.userData.belt : undefined;
      const valid = belt !== null && typeof belt === 'object' && belt.length === 3;
      for (let k = 0; k < 3; k++) into[8 + k] = valid ? beltPart(belt, k) : 0;
      return into;
    }
    const SIGN = new Float64Array(11);
    function sameSign(a, b) {
      for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
      return true;
    }

    /** Puts a drawn solid into the world as its object stands now: static, or kinematic if it has moved before. */
    function build(record) {
      const object = record.object;
      object.matrixWorld.decompose(v3, q4, v3b);
      const p = [v3.x, v3.y, v3.z], q = [q4.x, q4.y, q4.z, q4.w];
      if (Math.abs(v3b.x) < 1e-6 || Math.abs(v3b.y) < 1e-6 || Math.abs(v3b.z) < 1e-6) return false;
      const scale = [v3b.x, v3b.y, v3b.z];
      record.entry = cookedOf(object.geometry);
      if (record.entry === null) return false;
      record.geometry = object.geometry;
      signOf(object, record.sign);
      record.belt = beltOf(object);
      record.matrix.set(object.matrixWorld.elements);
      record.scale = scale;
      setPose(pose, p, q);
      const actor = record.kinematic ? sdk.createRigidDynamic(pose) : sdk.createRigidStatic(pose);
      if (record.kinematic) actor.setRigidBodyFlag(E.kinematic, true);
      record.actor = actor;
      record.pose = [p, q];
      const kind = KIND.DRAWN | (record.belt ? KIND.BELT : 0);
      const mat = record.belt ? beltMaterial() : material(0.5, 0);
      const put = (s, local) => {
        setVec(pv, s[0], s[1], s[2]);
        const meshScale = new P.PxMeshScale(pv, unitQuat);
        const geometry = new P.PxTriangleMeshGeometry(record.entry.mesh, meshScale, doubleSided);
        const shapeRecord = { handle: null, body: null, drawn: record, ground: false, trigger: false, shape: null };
        makeShape(actor, geometry, mat, false, 1, ALL, kind, local, shapeRecord);
        record.shapes.push(shapeRecord);
        P.destroy(geometry); P.destroy(meshScale);
      };
      if (object.isInstancedMesh) {
        for (let i = 0; i < object.count; i++) {
          object.getMatrixAt(i, m4b);
          m4b.decompose(v3, q4, v3c);
          put([scale[0] * v3c.x, scale[1] * v3c.y, scale[2] * v3c.z], [[v3.x * scale[0], v3.y * scale[1], v3.z * scale[2]], [q4.x, q4.y, q4.z, q4.w]]);
        }
      } else put(scale, null);
      pxScene.addActor(actor);
      return true;
    }

    /** Takes a drawn solid's actor out of the world (it may be built again). */
    function unbuild(record) {
      for (const shapeRecord of record.shapes) forgetShape(shapeRecord);
      record.shapes.length = 0;
      if (record.actor) { pxScene.removeActor(record.actor); record.actor.release(); record.actor = null; }
      if (record.entry) { letGo(record.entry); record.entry = null; }
      moving.delete(record);
    }

    /** Builds a drawn solid anew, keeping its cooked triangles meanwhile if they are still what it draws. False if it draws nothing now. */
    function rebuild(record) {
      const old = record.entry;
      if (old) old.refs += 1;
      unbuild(record);
      const built = build(record);
      if (old) letGo(old);
      return built;
    }

    /** Brings the drawn solids up to the scene as it stands: those that came, changed, moved, and went. */
    function walk() {
      walked = true;
      if (scene && typeof scene.updateMatrixWorld === 'function') scene.updateMatrixWorld();
      const mark = {};
      let solids = 0, triangles = 0;
      eachSolid((object) => {
        const count = triangleCount(object);
        const instances = object.isInstancedMesh ? Math.max(0, object.count) : 1;
        if (count === 0 || instances === 0) return;
        if (solids + instances > MAX_SOLIDS || triangles + count > MAX_SOLID_TRIANGLES) {
          once(`more than ${MAX_SOLIDS} solid objects or ${MAX_SOLID_TRIANGLES} solid triangles: the rest are passable`);
          return;
        }
        solids += instances; triangles += count;
        let record = drawn.get(object);
        if (record === undefined) {
          record = { object, actor: null, shapes: [], entry: null, geometry: null, sign: new Float64Array(11), belt: null, kinematic: false, matrix: new Float64Array(16), scale: null, pose: null, from: null, to: null, seen: mark };
          if (!build(record)) { unbuild(record); return; }
          drawn.set(object, record);
          return;
        }
        record.seen = mark;
        if (record.geometry !== object.geometry || !sameSign(record.sign, signOf(object, SIGN))) {
          if (!rebuild(record)) { drawn.delete(object); unbuild(record); }
          return;
        }
        const now = object.matrixWorld.elements;
        let same = true;
        for (let i = 0; i < 16; i++) if (now[i] !== record.matrix[i]) { same = false; break; }
        if (same) return;
        object.matrixWorld.decompose(v3, q4, v3b);
        const scaled = Math.abs(v3b.x - record.scale[0]) > 1e-6 || Math.abs(v3b.y - record.scale[1]) > 1e-6 || Math.abs(v3b.z - record.scale[2]) > 1e-6;
        if (scaled || !record.kinematic) {
          // It moved for the first time: kinematic from now on, from where it was, so that it moves what lies on it.
          const from = record.pose;
          const wasKinematic = record.kinematic;
          record.kinematic = true;
          if (!rebuild(record)) { drawn.delete(object); unbuild(record); return; }
          if (scaled && wasKinematic) return;
          record.actor.setGlobalPose(setPose(pose, from[0], from[1]));
          record.from = from;
        } else {
          record.from = record.pose;
        }
        record.matrix.set(now);
        record.to = [[v3.x, v3.y, v3.z], [q4.x, q4.y, q4.z, q4.w]];
        record.pose = record.to;
        moving.add(record);
      });
      for (const [object, record] of drawn) {
        if (record.seen === mark) continue;
        unbuild(record);
        drawn.delete(object);
      }
    }

    // ------------------------------------------------------------------------------------------
    // Bodies
    // ------------------------------------------------------------------------------------------

    const BODY_OPTIONS = ['position', 'quaternion', 'object', 'mass', 'density', 'linearDamping', 'angularDamping', 'ccd', 'lock', 'gravity', 'asleep'];
    const SHAPE_OPTIONS = ['offset', 'rotation', 'friction', 'restitution', 'trigger', 'layer', 'mask'];

    /** A body of the program's world (the contract's `Body`). */
    class Body {
      #r;
      constructor(record) { this.#r = record; }
      static record(body) { return #r in body ? body.#r : null; }
      get id() { return this.#r.id; }
      get kind() { return this.#r.kind; }
      get object() { return this.#r.object; }
      get position() { return this.#r.position; }
      get quaternion() { return this.#r.quaternion; }
      get velocity() { return this.#r.velocity; }
      get angularVelocity() { return this.#r.angularVelocity; }
      get removed() { return this.#r.removed; }
      get asleep() {
        const r = this.#r;
        if (r.removed || r.kind === 'static') return true;
        return r.actor.isSleeping();
      }
      shape(spec, options) { return addShape(live(this.#r, 'shape'), spec, options); }
      setVelocity(linear, angular) {
        const r = live(this.#r, 'setVelocity');
        if (r.kind !== 'dynamic') throw new TypeError(`body.setVelocity: body ${r.id} is ${r.kind}: only a dynamic body has a velocity to set (move a kinematic one with moveTo)`);
        const l = vec(linear, 'body.setVelocity(linear)');
        r.actor.setLinearVelocity(setVec(pv, l[0], l[1], l[2]), true);
        r.velocity.set(l[0], l[1], l[2]);
        if (angular !== undefined) {
          const a = vec(angular, 'body.setVelocity(linear, angular)');
          r.actor.setAngularVelocity(setVec(pv, a[0], a[1], a[2]), true);
          r.angularVelocity.set(a[0], a[1], a[2]);
        }
        awake.add(r);
      }
      addForce(force, at) { push(this.#r, 'addForce', force, at, false); }
      addImpulse(impulse, at) { push(this.#r, 'addImpulse', impulse, at, true); }
      addTorque(torque) {
        const r = dynamicOnly(this.#r, 'addTorque');
        const t = vec(torque, 'body.addTorque(torque)');
        r.force[3] += t[0]; r.force[4] += t[1]; r.force[5] += t[2];
        r.forced = true;
        awake.add(r);
      }
      moveTo(position, quaternion) {
        const r = live(this.#r, 'moveTo');
        if (r.kind !== 'kinematic') throw new TypeError(`body.moveTo: body ${r.id} is ${r.kind}: only a kinematic body is moved to a target (teleport the others)`);
        const p = vec(position, 'body.moveTo(position)');
        const q = quaternion === undefined || quaternion === null ? [r.quaternion.x, r.quaternion.y, r.quaternion.z, r.quaternion.w] : quat(quaternion, 'body.moveTo(position, quaternion)');
        r.to = [p, q];
        moving.add(r);
      }
      teleport(position, quaternion) {
        const r = live(this.#r, 'teleport');
        const p = vec(position, 'body.teleport(position)');
        const q = quaternion === undefined || quaternion === null ? [r.quaternion.x, r.quaternion.y, r.quaternion.z, r.quaternion.w] : quat(quaternion, 'body.teleport(position, quaternion)');
        r.actor.setGlobalPose(setPose(pose, p, q), true);
        r.position.set(p[0], p[1], p[2]);
        r.quaternion.set(q[0], q[1], q[2], q[3]);
        if (r.kind === 'kinematic') { r.to = null; moving.delete(r); }
        if (r.kind === 'dynamic') { awake.add(r); if (r.object) place(r.object, r.position, r.quaternion); }
      }
      wake() {
        const r = live(this.#r, 'wake');
        if (r.kind === 'static') return;
        r.actor.wakeUp();
        if (r.kind === 'dynamic') awake.add(r);
      }
      sleep() {
        const r = live(this.#r, 'sleep');
        if (r.kind === 'static') return;
        r.actor.putToSleep();
        if (r.kind === 'dynamic') { r.velocity.set(0, 0, 0); r.angularVelocity.set(0, 0, 0); }
      }
      remove() { if (!this.#r.removed) removeBody(this.#r); }
    }

    /** A shape of a body (the contract's `Shape`). */
    class Shape {
      #r;
      constructor(record) { this.#r = record; }
      get id() { return this.#r.id; }
      get body() { return this.#r.body.handle; }
      get trigger() { return this.#r.trigger; }
      remove() {
        const r = this.#r;
        if (r.removed) return;
        const body = r.body;
        body.actor.detachShape(r.shape, true);
        forgetShape(r);
        body.shapes.delete(r);
        if (body.kind === 'dynamic') { weigh(body); r.body.actor.wakeUp(); awake.add(body); }
      }
    }

    function live(record, what) {
      if (record.removed) throw new TypeError(`body.${what}: body ${record.id} was removed`);
      return record;
    }
    function dynamicOnly(record, what) {
      live(record, what);
      if (record.kind !== 'dynamic') throw new TypeError(`body.${what}: body ${record.id} is ${record.kind}: only a dynamic body is pushed by forces`);
      return record;
    }

    /** A force waits for the step, and acts through each of its substeps; an impulse acts once, at the next. */
    function push(record, what, given, at, impulse) {
      const r = dynamicOnly(record, what);
      const f = vec(given, `body.${what}(${impulse ? 'impulse' : 'force'})`);
      const point = at === undefined || at === null ? null : vec(at, `body.${what}(${impulse ? 'impulse' : 'force'}, at)`);
      awake.add(r);
      if (impulse) {
        setVec(pv, f[0], f[1], f[2]);
        if (point) ext.addForceAtPos(r.actor, pv, setVec(pv2, point[0], point[1], point[2]), E.impulse, true);
        else r.actor.addForce(pv, E.impulse, true);
        return;
      }
      r.force[0] += f[0]; r.force[1] += f[1]; r.force[2] += f[2];
      if (point) {
        // About the centre of mass: the turn the force gives.
        const centre = centreOf(r);
        const dx = point[0] - centre[0], dy = point[1] - centre[1], dz = point[2] - centre[2];
        r.force[3] += dy * f[2] - dz * f[1];
        r.force[4] += dz * f[0] - dx * f[2];
        r.force[5] += dx * f[1] - dy * f[0];
      }
      r.forced = true;
    }

    function centreOf(record) {
      const g = record.actor.getGlobalPose();
      const c = record.actor.getCMassLocalPose().p;
      q4.set(g.q.x, g.q.y, g.q.z, g.q.w);
      v3.set(c.x, c.y, c.z).applyQuaternion(q4);
      return [g.p.x + v3.x, g.p.y + v3.y, g.p.z + v3.z];
    }

    /** Sets a dynamic body's mass and inertia from its shapes: the mass given, or its density. */
    function weigh(record) {
      if (record.kind !== 'dynamic') return;
      let solidShapes = 0;
      for (const shape of record.shapes) if (!shape.trigger) solidShapes += 1;
      const done = solidShapes > 0 && (record.mass !== undefined
        ? ext.setMassAndUpdateInertia(record.actor, record.mass)
        : ext.updateMassAndInertia(record.actor, record.density));
      if (!done) {
        record.actor.setMass(record.mass ?? 1);
        record.actor.setMassSpaceInertiaTensor(setVec(pv, 1, 1, 1));
      }
    }

    function makeBody(kind, given) {
      if (closed) throw new TypeError('physics.body: the world was closed');
      if (!KINDS.includes(kind)) throw new TypeError(`physics.body: the kind must be one of '${KINDS.join("', '")}'`);
      const o = optionsOf(given, 'physics.body', BODY_OPTIONS);
      const object = o.object === undefined || o.object === null ? null : objectOf(o.object, 'physics.body({ object })');
      if (object !== null && bound.has(object)) throw new TypeError(`physics.body({ object }): that object is bound to body ${bound.get(object).id} already`);
      if (object !== null && object === scene) throw new TypeError('physics.body({ object }): the scene itself cannot be bound to a body');
      let p = [0, 0, 0], q = [0, 0, 0, 1];
      if (object !== null) {
        object.updateWorldMatrix(true, false);
        object.matrixWorld.decompose(v3, q4, v3b);
        p = [v3.x, v3.y, v3.z]; q = [q4.x, q4.y, q4.z, q4.w];
      }
      if (o.position !== undefined) p = vec(o.position, 'physics.body({ position })');
      if (o.quaternion !== undefined) q = quat(o.quaternion, 'physics.body({ quaternion })');
      const dynamic = kind === 'dynamic';
      if (!dynamic) {
        for (const name of ['mass', 'density', 'linearDamping', 'angularDamping', 'ccd', 'lock', 'gravity', 'asleep']) {
          if (o[name] !== undefined && !(kind === 'kinematic' && name === 'asleep')) throw new TypeError(`physics.body: '${name}' is for a dynamic body, and this one is ${kind}`);
        }
      }
      const mass = o.mass === undefined ? undefined : positive(o.mass, 'physics.body({ mass })');
      const density = o.density === undefined ? 1000 : positive(o.density, 'physics.body({ density })');
      const linearDamping = o.linearDamping === undefined ? 0 : nonNegative(o.linearDamping, 'physics.body({ linearDamping })');
      const angularDamping = o.angularDamping === undefined ? 0.05 : nonNegative(o.angularDamping, 'physics.body({ angularDamping })');
      for (const name of ['ccd', 'gravity', 'asleep']) if (o[name] !== undefined && typeof o[name] !== 'boolean') throw new TypeError(`physics.body({ ${name} }) must be true or false`);
      const lock = o.lock === undefined ? null : locksOf(o.lock);

      setPose(pose, p, q);
      const actor = kind === 'static' ? sdk.createRigidStatic(pose) : sdk.createRigidDynamic(pose);
      const record = {
        id: ++ids.body, kind, handle: null, actor, object, shapes: new Set(), joints: new Set(), removed: false,
        position: new THREE.Vector3(p[0], p[1], p[2]), quaternion: new THREE.Quaternion(q[0], q[1], q[2], q[3]),
        velocity: new THREE.Vector3(), angularVelocity: new THREE.Vector3(),
        mass, density, ccd: o.ccd === true,
        force: new Float64Array(6), forced: false, pre: new Float64Array(9), preAt: -1, from: null, to: null, last: [p, q],
      };
      record.handle = new Body(record);
      if (kind === 'kinematic') { actor.setRigidBodyFlag(E.kinematic, true); kinematics.add(record); }
      if (dynamic) {
        actor.setActorFlag(E.sleepNotifies, true);
        actor.setLinearDamping(linearDamping);
        actor.setAngularDamping(angularDamping);
        if (record.ccd) actor.setRigidBodyFlag(E.bodyCcd, true);
        if (o.gravity === false) actor.setActorFlag(E.noGravity, true);
        if (lock) {
          const flags = [E.lockLX, E.lockLY, E.lockLZ, E.lockAX, E.lockAY, E.lockAZ];
          for (let k = 0; k < 6; k++) if (lock[k]) actor.setRigidDynamicLockFlag(flags[k], true);
        }
        weigh(record);
      }
      pxScene.addActor(actor);
      bodies.add(record);
      bodiesByActor.set(actor.ptr, record);
      if (object !== null) { bound.set(object, record); unshaped.add(record); }
      if (dynamic) { if (o.asleep === true) actor.putToSleep(); else awake.add(record); }
      if (kind === 'kinematic' && o.asleep === true) actor.putToSleep();
      return record.handle;
    }

    function locksOf(lock) {
      const what = 'physics.body({ lock }) must be { position: [x, y, z], rotation: [x, y, z] } of true or false';
      if (lock === null || typeof lock !== 'object') throw new TypeError(what);
      for (const key of Object.keys(lock)) if (key !== 'position' && key !== 'rotation') throw new TypeError(what);
      const three = (value) => {
        if (value === undefined) return [false, false, false];
        if (value === null || typeof value !== 'object' || value.length !== 3 || ![0, 1, 2].every((k) => typeof value[k] === 'boolean')) throw new TypeError(what);
        return [value[0], value[1], value[2]];
      };
      return [...three(lock.position), ...three(lock.rotation)];
    }

    /** Adds a shape: one of box, sphere, capsule, convex and mesh, with what the options say. */
    function addShape(record, spec, given) {
      if (spec === null || typeof spec !== 'object') throw new TypeError('body.shape takes { box }, { sphere }, { capsule }, { convex } or { mesh }');
      const names = Object.keys(spec);
      if (names.length !== 1 || !['box', 'sphere', 'capsule', 'convex', 'mesh'].includes(names[0])) throw new TypeError('body.shape takes one of { box: [hx, hy, hz] }, { sphere: r }, { capsule: [r, halfHeight] }, { convex: points }, { mesh: triangles }');
      const o = optionsOf(given, 'body.shape', SHAPE_OPTIONS);
      const offset = o.offset === undefined ? [0, 0, 0] : vec(o.offset, 'body.shape({ offset })');
      const rotation = o.rotation === undefined ? [0, 0, 0, 1] : quat(o.rotation, 'body.shape({ rotation })');
      const friction = o.friction === undefined ? 0.5 : nonNegative(o.friction, 'body.shape({ friction })');
      const restitution = o.restitution === undefined ? 0 : nonNegative(o.restitution, 'body.shape({ restitution })');
      if (restitution > 1) throw new TypeError('body.shape({ restitution }) must be from 0 to 1');
      if (o.trigger !== undefined && typeof o.trigger !== 'boolean') throw new TypeError('body.shape({ trigger }) must be true or false');
      const layer = layerOf(o.layer, 'body.shape({ layer })');
      const mask = maskOf(o.mask, 'body.shape({ mask })');
      const name = names[0];
      if (name === 'mesh' && record.kind === 'dynamic') throw new TypeError('body.shape({ mesh }): a dynamic body cannot have a mesh shape: give it boxes, spheres, capsules or convex hulls');
      const made = geometryOf(name, spec[name], 'body.shape');
      unshaped.delete(record);
      try {
        return attach(record, made, offset, rotation, friction, restitution, o.trigger === true, layer, mask);
      } finally {
        made.free();
      }
    }

    /**
     * A PhysX geometry of what the author gave, and what frees it: { geometry, turn, offset, free }. `turn` is
     * the rotation the geometry needs (a capsule stands up), `offset` where it is from the shape's origin (a box
     * that stands in for a flat hull).
     */
    function geometryOf(name, value, what) {
      if (name === 'box') {
        const h = vec(value, `${what}({ box }) takes [hx, hy, hz], half the sides, and`);
        for (const n of h) positive(n, `${what}({ box }): each half side`);
        const geometry = new P.PxBoxGeometry(h[0], h[1], h[2]);
        return { geometry, turn: null, offset: null, free: () => P.destroy(geometry) };
      }
      if (name === 'sphere') {
        const geometry = new P.PxSphereGeometry(positive(value, `${what}({ sphere }): the radius`));
        return { geometry, turn: null, offset: null, free: () => P.destroy(geometry) };
      }
      if (name === 'capsule') {
        if (value === null || typeof value !== 'object' || value.length !== 2) throw new TypeError(`${what}({ capsule }) takes [radius, halfHeight]`);
        const geometry = new P.PxCapsuleGeometry(positive(value[0], `${what}({ capsule }): the radius`), positive(value[1], `${what}({ capsule }): the half height`));
        return { geometry, turn: UPRIGHT, offset: null, free: () => P.destroy(geometry) };
      }
      if (name === 'convex') {
        const positions = convexPointsOf(value, what);
        return hullOf(positions, what);
      }
      // A mesh: an Object3D, a BufferGeometry, or { positions, indices }.
      const made = meshTrianglesOf(value, what);
      const mesh = cookTriangles(made.positions, made.indices);
      if (!mesh) throw new TypeError(`${what}({ mesh }): its triangles could not be made into a mesh`);
      const geometry = new P.PxTriangleMeshGeometry(mesh, undefined, doubleSided);
      return { geometry, turn: null, offset: null, free: () => { P.destroy(geometry); mesh.release(); } };
    }

    /** The hull of points, or a box around them if they make none (a flat thing). */
    function hullOf(positions, what) {
      const mesh = cookConvex(positions);
      if (mesh) {
        const geometry = new P.PxConvexMeshGeometry(mesh);
        return { geometry, turn: null, offset: null, free: () => { P.destroy(geometry); mesh.release(); } };
      }
      if (positions.length < 3) throw new TypeError(`${what}({ convex }): there are no points`);
      const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < positions.length; i += 3) for (let k = 0; k < 3; k++) { low[k] = Math.min(low[k], positions[i + k]); high[k] = Math.max(high[k], positions[i + k]); }
      const geometry = new P.PxBoxGeometry(...[0, 1, 2].map((k) => Math.max(0.005, (high[k] - low[k]) / 2)));
      return { geometry, turn: null, offset: [0, 1, 2].map((k) => (high[k] + low[k]) / 2), free: () => P.destroy(geometry) };
    }

    function convexPointsOf(value, what) {
      if (Object.prototype.toString.call(value) === '[object Float32Array]') {
        if (value.length < 3 || value.length % 3 !== 0) throw new TypeError(`${what}({ convex }): a Float32Array of points holds x, y, z for each`);
        for (let i = 0; i < value.length; i++) if (!Number.isFinite(value[i])) throw new TypeError(`${what}({ convex }): every number must be finite`);
        return value;
      }
      const out = [];
      if (value && value.isBufferGeometry) pointsInto(out, value, null);
      else if (value && value.isObject3D) eachMesh(value, true, (mesh, matrix) => pointsInto(out, mesh.geometry, matrix));
      else throw new TypeError(`${what}({ convex }) takes an Object3D, a BufferGeometry or a Float32Array of points`);
      if (out.length < 3) throw new TypeError(`${what}({ convex }): it has no points`);
      return Float32Array.from(out);
    }

    function meshTrianglesOf(value, what) {
      if (value && value.isBufferGeometry) {
        const made = trianglesOf(value);
        if (made === null) throw new TypeError(`${what}({ mesh }): the geometry draws no triangles`);
        return made;
      }
      if (value && value.isObject3D) {
        const out = { positions: [], indices: [] };
        eachMesh(value, true, (mesh, matrix) => trianglesInto(out, mesh.geometry, matrix));
        if (out.indices.length < 3) throw new TypeError(`${what}({ mesh }): it draws no triangles`);
        return { positions: Float32Array.from(out.positions), indices: Uint32Array.from(out.indices) };
      }
      if (value !== null && typeof value === 'object' && value.positions && value.indices) {
        const positions = Float32Array.from(value.positions);
        const indices = Uint32Array.from(value.indices);
        const n = positions.length / 3;
        if (positions.length % 3 !== 0 || indices.length % 3 !== 0 || indices.length < 3) throw new TypeError(`${what}({ mesh }): positions hold x, y, z for each point and indices three for each triangle`);
        for (let i = 0; i < positions.length; i++) if (!Number.isFinite(positions[i])) throw new TypeError(`${what}({ mesh }): every position must be finite`);
        for (let i = 0; i < indices.length; i++) if (indices[i] >= n || !Number.isInteger(value.indices[i])) throw new TypeError(`${what}({ mesh }): an index names no point`);
        return { positions, indices };
      }
      throw new TypeError(`${what}({ mesh }) takes an Object3D, a BufferGeometry or { positions, indices }`);
    }

    /** Attaches a made geometry to a body as a new shape, and gives its handle. */
    function attach(record, made, offset, rotation, friction, restitution, trigger, layer, mask) {
      q4.set(rotation[0], rotation[1], rotation[2], rotation[3]);
      v3.set(0, 0, 0);
      if (made.offset) v3.set(made.offset[0], made.offset[1], made.offset[2]).applyQuaternion(q4);
      if (made.turn) q4.multiply(made.turn);
      const local = [[offset[0] + v3.x, offset[1] + v3.y, offset[2] + v3.z], [q4.x, q4.y, q4.z, q4.w]];
      const shapeRecord = { id: ++ids.shape, handle: null, body: record, drawn: null, ground: false, trigger, shape: null, removed: false };
      shapeRecord.handle = new Shape(shapeRecord);
      makeShape(record.actor, made.geometry, material(friction, restitution), trigger, layer, mask, record.ccd ? KIND.CCD : 0, local, shapeRecord);
      record.shapes.add(shapeRecord);
      if (record.kind === 'dynamic') { weigh(record); awake.add(record); }
      return shapeRecord.handle;
    }

    /**
     * A body bound to an object, with no shape of its own yet, takes the object's drawn geometry: static and
     * kinematic bodies its triangles, dynamic ones a convex hull of each mesh and instance.
     */
    function shapeFromObject(record) {
      unshaped.delete(record);
      if (record.shapes.size > 0 || record.removed) return;
      if (record.kind === 'dynamic') {
        eachMesh(record.object, false, (mesh, matrix) => {
          const out = [];
          pointsInto(out, mesh.geometry, matrix);
          if (out.length < 3) return;
          const made = hullOf(Float32Array.from(out), 'physics.body({ object })');
          try { attach(record, made, [0, 0, 0], [0, 0, 0, 1], 0.5, 0, false, 1, ALL); } finally { made.free(); }
        });
      } else {
        const out = { positions: [], indices: [] };
        eachMesh(record.object, false, (mesh, matrix) => trianglesInto(out, mesh.geometry, matrix));
        const mesh = out.indices.length >= 3 && cookTriangles(Float32Array.from(out.positions), Uint32Array.from(out.indices));
        if (!mesh) return;
        const geometry = new P.PxTriangleMeshGeometry(mesh, undefined, doubleSided);
        try {
          attach(record, { geometry, turn: null, offset: null }, [0, 0, 0], [0, 0, 0, 1], 0.5, 0, false, 1, ALL);
        } finally { P.destroy(geometry); mesh.release(); }
      }
      if (record.shapes.size === 0) once(`body ${record.id} is bound to an object that draws nothing it can be made of: give it a shape`);
    }

    function forgetShape(shapeRecord) {
      shapesByPtr.delete(shapeRecord.shape.ptr);
      shapeRecord.removed = true;
      // Whoever was in a trigger that goes, or who goes from one, leaves it: said at the next step.
      const own = inside.get(shapeRecord);
      if (own !== undefined) {
        for (const other of own) pending.push({ type: 'leave', trigger: shapeRecord.handle, other: other.handle });
        inside.delete(shapeRecord);
      }
      for (const [trigger, others] of inside) if (others.delete(shapeRecord)) pending.push({ type: 'leave', trigger: trigger.handle, other: shapeRecord.handle });
      if (shapeRecord.drawn) for (const touching of belts.values()) touching.delete(shapeRecord.drawn);
    }

    function removeBody(record) {
      for (const joint of [...record.joints]) removeJoint(joint);
      for (const shapeRecord of record.shapes) forgetShape(shapeRecord);
      record.shapes.clear();
      pxScene.removeActor(record.actor);
      bodiesByActor.delete(record.actor.ptr);
      record.actor.release();
      record.actor = null;
      record.removed = true;
      bodies.delete(record);
      awake.delete(record); moving.delete(record); kinematics.delete(record); unshaped.delete(record); belts.delete(record);
      if (record.object !== null && bound.get(record.object) === record) bound.delete(record.object);
    }

    /** Puts an object where a body is, in the block's frame, whatever its parent. */
    function place(object, position, quaternion) {
      const parent = object.parent;
      if (parent === null || parent === scene && isIdentity(parent.matrixWorld)) {
        object.position.copy(position);
        object.quaternion.copy(quaternion);
      } else {
        parent.updateWorldMatrix(true, false);
        object.updateWorldMatrix(false, false);
        object.matrixWorld.decompose(v3c, q4b, v3b);
        m4c.compose(position, quaternion, v3b);
        m4b.copy(parent.matrixWorld).invert().multiply(m4c);
        m4b.decompose(object.position, object.quaternion, object.scale);
      }
      if (!object.matrixAutoUpdate) object.updateMatrix();
    }
    function isIdentity(matrix) {
      const e = matrix.elements;
      return e[0] === 1 && e[5] === 1 && e[10] === 1 && e[15] === 1 && e[1] === 0 && e[2] === 0 && e[3] === 0 && e[4] === 0 && e[6] === 0 && e[7] === 0 && e[8] === 0 && e[9] === 0 && e[11] === 0 && e[12] === 0 && e[13] === 0 && e[14] === 0;
    }

    // ------------------------------------------------------------------------------------------
    // Joints
    // ------------------------------------------------------------------------------------------

    const JOINT_OPTIONS = ['at', 'to', 'axis', 'min', 'max', 'motor', 'stiffness', 'damping', 'breaks'];

    /** A joint between two bodies, or a body and the world (the contract's `Joint`). */
    class Joint {
      #r;
      constructor(record) { this.#r = record; }
      get id() { return this.#r.id; }
      get kind() { return this.#r.kind; }
      get broken() { return this.#r.broken; }
      set(change) {
        const r = this.#r;
        if (r.removed) throw new TypeError(`joint.set: joint ${r.id} was removed`);
        const o = optionsOf(change, 'joint.set', ['motor', 'min', 'max', 'stiffness', 'damping']);
        configure(r, o, false);
      }
      remove() { if (!this.#r.removed) removeJoint(this.#r); }
    }

    function makeJoint(kind, a, b, given) {
      if (closed) throw new TypeError('physics.joint: the world was closed');
      if (!JOINTS.includes(kind)) throw new TypeError(`physics.joint: the kind must be one of '${JOINTS.join("', '")}'`);
      const A = a === null || a === undefined ? null : bodyOf(a, 'physics.joint(kind, a)');
      const B = bodyOf(b, 'physics.joint(kind, a, b)');
      if (A === B) throw new TypeError('physics.joint: a body cannot be joined to itself');
      if ((A === null || A.kind !== 'dynamic') && B.kind !== 'dynamic') throw new TypeError('physics.joint: at least one of the two must be a dynamic body');
      const o = optionsOf(given, `physics.joint('${kind}')`, JOINT_OPTIONS);
      const distance = kind === 'rope' || kind === 'spring';
      for (const name of ['axis', 'motor']) if (o[name] !== undefined && !(name === 'axis' ? ['hinge', 'slider', 'ball'] : ['hinge', 'slider']).includes(kind)) throw new TypeError(`physics.joint('${kind}'): '${name}' is not for this kind`);
      if (o.to !== undefined && !distance) throw new TypeError(`physics.joint('${kind}'): 'to' is for a rope or a spring`);
      if ((o.min !== undefined || o.max !== undefined) && kind === 'fixed') throw new TypeError("physics.joint('fixed'): it has no limits");
      if ((o.stiffness !== undefined || o.damping !== undefined) && kind === 'fixed') throw new TypeError("physics.joint('fixed'): it has no spring");
      const bPos = [B.position.x, B.position.y, B.position.z];
      const at = o.at !== undefined ? vec(o.at, `physics.joint('${kind}', { at })`) : distance && A !== null ? [A.position.x, A.position.y, A.position.z] : bPos;
      const to = o.to !== undefined ? vec(o.to, `physics.joint('${kind}', { to })`) : bPos;
      let axis = o.axis !== undefined ? direction(o.axis, `physics.joint('${kind}', { axis })`) : [1, 0, 0];
      if (kind === 'ball' && o.axis === undefined) {
        const d = [bPos[0] - at[0], bPos[1] - at[1], bPos[2] - at[2]];
        const length = Math.hypot(d[0], d[1], d[2]);
        axis = length > 1e-6 ? d.map((n) => n / length) : [0, -1, 0];
      }
      const breaks = o.breaks === undefined ? Infinity : positive(o.breaks, `physics.joint('${kind}', { breaks })`);

      // The joint's frame in the block: at `at`, its x along the axis; each body holds it in its own frame.
      q4.setFromUnitVectors(X, v3.set(axis[0], axis[1], axis[2]));
      const frame = [at, [q4.x, q4.y, q4.z, q4.w]];
      const frameB = distance ? [to, frame[1]] : frame;
      const local = (record, f) => {
        if (record === null) return setPose(pose, f[0], f[1]);
        m4.compose(record.position, record.quaternion, v3c.set(1, 1, 1)).invert();
        m4b.compose(v3.set(f[0][0], f[0][1], f[0][2]), q4b.set(f[1][0], f[1][1], f[1][2], f[1][3]), v3c);
        m4.multiply(m4b).decompose(v3, q4b, v3c);
        return setPose(record === B ? pose2 : pose, [v3.x, v3.y, v3.z], [q4b.x, q4b.y, q4b.z, q4b.w]);
      };
      const frame0 = local(A, frame);
      const frame1 = local(B, frameB);
      const actorA = A === null ? null : A.actor;
      let joint;
      if (kind === 'fixed') joint = P.FixedJointCreate(sdk, actorA, frame0, B.actor, frame1);
      else if (kind === 'hinge') joint = P.RevoluteJointCreate(sdk, actorA, frame0, B.actor, frame1);
      else if (kind === 'ball') joint = P.SphericalJointCreate(sdk, actorA, frame0, B.actor, frame1);
      else if (kind === 'slider') joint = P.D6JointCreate(sdk, actorA, frame0, B.actor, frame1);
      else joint = P.DistanceJointCreate(sdk, actorA, frame0, B.actor, frame1);
      const record = {
        id: ++ids.joint, kind, joint, a: A, b: B, handle: null, broken: false, removed: false, breaks,
        length: Math.hypot(to[0] - at[0], to[1] - at[1], to[2] - at[2]),
        min: undefined, max: undefined, motor: null, stiffness: undefined, damping: undefined,
      };
      record.handle = new Joint(record);
      try {
        if (kind === 'slider') joint.setMotion(E.d6X, E.d6Free);
        configure(record, o, true);
      } catch (error) {
        joint.release();
        throw error;
      }
      if (breaks !== Infinity) joint.setBreakForce(breaks, breaks);
      joints.add(record);
      if (A !== null) A.joints.add(record);
      B.joints.add(record);
      for (const body of [A, B]) if (body !== null && body.kind === 'dynamic') { body.actor.wakeUp(); awake.add(body); }
      return record.handle;
    }

    /** Sets a joint's limits, motor and spring from what is given, over what it had. */
    function configure(record, o, first) {
      const { kind, joint } = record;
      const what = `joint '${kind}'`;
      if (o.min !== undefined) record.min = finite(o.min, `${what}: min`);
      if (o.max !== undefined) record.max = finite(o.max, `${what}: max`);
      if (o.stiffness !== undefined) record.stiffness = nonNegative(o.stiffness, `${what}: stiffness`);
      if (o.damping !== undefined) record.damping = nonNegative(o.damping, `${what}: damping`);
      if (o.motor !== undefined) {
        if (o.motor === null) record.motor = null;
        else {
          if (typeof o.motor !== 'object') throw new TypeError(`${what}: motor must be { speed, force } or null`);
          for (const key of Object.keys(o.motor)) if (key !== 'speed' && key !== 'force') throw new TypeError(`${what}: motor must be { speed, force } or null`);
          record.motor = { speed: finite(o.motor.speed, `${what}: motor.speed`), force: o.motor.force === undefined ? 1e30 : positive(o.motor.force, `${what}: motor.force`) };
        }
      }
      const soft = record.stiffness !== undefined && record.stiffness > 0;
      const spring = () => new P.PxSpring(record.stiffness ?? 0, record.damping ?? 0);
      if (kind === 'hinge') {
        if (record.min !== undefined || record.max !== undefined) {
          const low = record.min ?? -Math.PI, high = record.max ?? Math.PI;
          if (!(low < high) || low < -2 * Math.PI || high > 2 * Math.PI) throw new TypeError(`${what}: min and max are radians from -2π to 2π, min below max`);
          const made = soft ? spring() : null;
          const limit = made ? new P.PxJointAngularLimitPair(low, high, made) : new P.PxJointAngularLimitPair(low, high);
          joint.setLimit(limit);
          P.destroy(limit); if (made) P.destroy(made);
          joint.setRevoluteJointFlag(E.revoluteLimit, true);
        }
        joint.setRevoluteJointFlag(E.revoluteDrive, record.motor !== null);
        if (record.motor !== null) {
          joint.setDriveVelocity(record.motor.speed, true);
          joint.setDriveForceLimit(record.motor.force);
        }
      } else if (kind === 'slider') {
        if (record.min !== undefined || record.max !== undefined) {
          const low = record.min ?? -1e6, high = record.max ?? 1e6;
          if (!(low <= high)) throw new TypeError(`${what}: min must not be above max`);
          const made = spring();
          const limit = new P.PxJointLinearLimitPair(low, high, made);
          joint.setLinearLimit(E.d6X, limit);
          P.destroy(limit); P.destroy(made);
          joint.setMotion(E.d6X, E.d6Limited);
        }
        if (record.motor !== null) {
          const drive = new P.PxD6JointDrive(0, record.motor.force * 1e3, record.motor.force, false);
          joint.setDrive(E.driveX, drive);
          P.destroy(drive);
          joint.setDriveVelocity(setVec(pv, record.motor.speed, 0, 0), setVec(pv2, 0, 0, 0));
        } else if (!first) {
          const drive = new P.PxD6JointDrive(0, 0, 0, false);
          joint.setDrive(E.driveX, drive);
          P.destroy(drive);
        }
      } else if (kind === 'ball') {
        if (record.max !== undefined) {
          const angle = record.max;
          if (!(angle > 0 && angle < Math.PI)) throw new TypeError(`${what}: max is the widest it swings from its axis, in radians, above 0 and below π`);
          const made = soft ? spring() : null;
          const cone = made ? new P.PxJointLimitCone(angle, angle, made) : new P.PxJointLimitCone(angle, angle);
          joint.setLimitCone(cone);
          P.destroy(cone); if (made) P.destroy(made);
          joint.setSphericalJointFlag(E.sphericalLimit, true);
        }
      } else if (kind === 'rope') {
        const length = record.max ?? record.length;
        if (!(length >= 0)) throw new TypeError(`${what}: max is its length, 0 or more`);
        joint.setMinDistance(0);
        joint.setMaxDistance(length);
        joint.setTolerance(0.001);
        joint.setDistanceJointFlag(E.distanceMax, true);
        joint.setDistanceJointFlag(E.distanceMin, false);
        joint.setDistanceJointFlag(E.distanceSpring, soft);
        if (soft) { joint.setStiffness(record.stiffness); joint.setDamping(record.damping ?? 0); }
      } else if (kind === 'spring') {
        const low = record.min ?? record.length, high = record.max ?? Math.max(low, record.length);
        if (!(low >= 0 && low <= high)) throw new TypeError(`${what}: min and max are the lengths it rests between, 0 or more, min not above max`);
        joint.setMinDistance(low);
        joint.setMaxDistance(high);
        joint.setTolerance(0.001);
        joint.setDistanceJointFlag(E.distanceMin, true);
        joint.setDistanceJointFlag(E.distanceMax, true);
        joint.setDistanceJointFlag(E.distanceSpring, true);
        joint.setStiffness(record.stiffness ?? 100);
        joint.setDamping(record.damping ?? 2);
      }
      for (const body of [record.a, record.b]) if (body !== null && body.kind === 'dynamic' && !first) { body.actor.wakeUp(); awake.add(body); }
    }

    function removeJoint(record) {
      record.removed = true;
      record.joint.release();
      joints.delete(record);
      if (record.a !== null) record.a.joints.delete(record);
      record.b.joints.delete(record);
      for (const body of [record.a, record.b]) if (body !== null && body.kind === 'dynamic' && !body.removed) { body.actor.wakeUp(); awake.add(body); }
    }

    // ------------------------------------------------------------------------------------------
    // What PhysX says while it steps
    // ------------------------------------------------------------------------------------------

    /**
     * The filter shader: whether two shapes meet, and what their meeting reports. Each one's mask must hold the
     * other's layer. A trigger meets the shapes of bodies, not the ground, the drawn solids or another trigger,
     * and not if both are static. Two shapes neither of which is a moving dynamic body never touch.
     */
    function pairOf(a0, layer0, mask0, kind0, _w03, a1, layer1, mask1, kind1) {
      if ((layer0 & mask1) === 0 || (layer1 & mask0) === 0) return E.kill;
      const trigger0 = (a0 & E.attrTrigger) !== 0, trigger1 = (a1 & E.attrTrigger) !== 0;
      const static0 = (a0 & 15) === 0, static1 = (a1 & 15) === 0;
      const moving0 = !static0 && (a0 & E.attrKinematic) === 0, moving1 = !static1 && (a1 & E.attrKinematic) === 0;
      if (trigger0 || trigger1) {
        if ((trigger0 && trigger1) || ((kind0 | kind1) & (KIND.GROUND | KIND.DRAWN)) !== 0 || (static0 && static1)) return E.kill;
        shaderOut.outputPairFlags = E.triggerDefault;
        return E.keepPair;
      }
      if (!moving0 && !moving1) return E.kill;
      let flags = E.contactDefault | E.touchFound | E.contactPoints;
      if (((kind0 | kind1) & KIND.BELT) !== 0) flags |= E.touchLost;
      if (((kind0 | kind1) & KIND.CCD) !== 0) flags |= E.ccdContact;
      shaderOut.outputPairFlags = flags;
      return E.keepPair;
    }

    function onWake(actors, count) {
      for (let i = 0; i < count; i++) {
        const record = bodiesByActor.get(P.HEAPU32[(actors >> 2) + i]);
        if (record !== undefined && record.kind === 'dynamic') awake.add(record);
      }
    }

    function eventOf(type) {
      const pool = pools[type === 'leave' ? 'enter' : type];
      const k = used[type === 'leave' ? 'enter' : type]++;
      let event = pool[k];
      if (event === undefined) {
        event = type === 'contact'
          ? { type, a: null, b: null, shapeA: null, shapeB: null, objectA: null, objectB: null, point: [0, 0, 0], normal: [0, 0, 0], impulse: 0, speed: 0 }
          : type === 'broke' ? { type, joint: null } : { type, trigger: null, other: null };
        pool[k] = event;
      }
      event.type = type;
      events.push(event);
      return event;
    }

    /** The velocity of one side of a contact at a point, before the substep: into `out`. */
    function velocityAt(record, x, y, z, out) {
      out[0] = 0; out[1] = 0; out[2] = 0;
      let actor = null, pre = null;
      if (record.body !== null) {
        if (record.body.kind === 'static') return;
        if (record.body.preAt === substep) pre = record.body.pre;
        actor = record.body.actor;
      } else if (record.drawn !== null && record.drawn.kinematic) actor = record.drawn.actor;
      if (actor === null) return;
      let vx, vy, vz, wx, wy, wz, px, py, pz;
      if (pre !== null) {
        vx = pre[0]; vy = pre[1]; vz = pre[2]; wx = pre[3]; wy = pre[4]; wz = pre[5]; px = pre[6]; py = pre[7]; pz = pre[8];
      } else {
        const v = actor.getLinearVelocity(); vx = v.x; vy = v.y; vz = v.z;
        const w = actor.getAngularVelocity(); wx = w.x; wy = w.y; wz = w.z;
        const g = actor.getGlobalPose().p; px = g.x; py = g.y; pz = g.z;
      }
      const rx = x - px, ry = y - py, rz = z - pz;
      out[0] = vx + wy * rz - wz * ry;
      out[1] = vy + wz * rx - wx * rz;
      out[2] = vz + wx * ry - wy * rx;
    }
    const va = [0, 0, 0], vb = [0, 0, 0];

    function onContact(_header, pairs, count) {
      const first = P.wrapPointer(pairs, P.PxContactPair);
      for (let i = 0; i < count; i++) {
        const pair = helpers.getContactPairAt(first, i);
        const removed = pair.flags;
        if (removed.isSet(E.removed0) || removed.isSet(E.removed1)) continue;
        const s0 = shapesByPtr.get(pair.get_shapes(0).ptr);
        const s1 = shapesByPtr.get(pair.get_shapes(1).ptr);
        if (s0 === undefined || s1 === undefined) continue;
        const flags = pair.events;
        if (flags.isSet(E.touchLost)) {
          const [body, belt] = s0.body !== null && s1.drawn !== null ? [s0.body, s1.drawn] : [s1.body, s0.drawn];
          if (body && belt) belts.get(body)?.delete(belt);
          continue;
        }
        if (!flags.isSet(E.touchFound)) continue;
        const n = Math.min(POINTS, pair.extractContacts(points.begin(), POINTS));
        if (n === 0) continue;
        let x = 0, y = 0, z = 0, impulse = 0;
        for (let k = 0; k < n; k++) {
          const point = points.get(k);
          x += point.position.x; y += point.position.y; z += point.position.z;
          const j = point.impulse;
          impulse += Math.hypot(j.x, j.y, j.z);
        }
        x /= n; y /= n; z /= n;
        const normal = points.get(0).normal;
        const nx = normal.x, ny = normal.y, nz = normal.z;
        velocityAt(s0, x, y, z, va);
        velocityAt(s1, x, y, z, vb);
        const speed = Math.abs((va[0] - vb[0]) * nx + (va[1] - vb[1]) * ny + (va[2] - vb[2]) * nz);
        const event = eventOf('contact');
        event.a = s0.body ? s0.body.handle : null; event.b = s1.body ? s1.body.handle : null;
        event.shapeA = s0.handle; event.shapeB = s1.handle;
        event.objectA = s0.body ? s0.body.object : s0.drawn ? s0.drawn.object : null;
        event.objectB = s1.body ? s1.body.object : s1.drawn ? s1.drawn.object : null;
        event.point[0] = x; event.point[1] = y; event.point[2] = z;
        event.normal[0] = nx; event.normal[1] = ny; event.normal[2] = nz;
        event.impulse = impulse;
        event.speed = speed;
        // A dynamic body on a belt: kept until they part.
        for (const [body, other, sign] of [[s0.body, s1.drawn, 1], [s1.body, s0.drawn, -1]]) {
          if (body === null || other === null || other.belt === null || body.kind !== 'dynamic') continue;
          let touching = belts.get(body);
          if (touching === undefined) belts.set(body, (touching = new Map()));
          touching.set(other, [nx * sign, ny * sign, nz * sign]);
        }
      }
    }

    function onTrigger(pairs, count) {
      const first = P.wrapPointer(pairs, P.PxTriggerPair);
      for (let i = 0; i < count; i++) {
        const pair = helpers.getTriggerPairAt(first, i);
        if (pair.flags.isSet(E.removedTrigger) || pair.flags.isSet(E.removedOther)) continue;
        const trigger = shapesByPtr.get(pair.triggerShape.ptr);
        const other = shapesByPtr.get(pair.otherShape.ptr);
        if (trigger === undefined || other === undefined || trigger.handle === null || other.handle === null) continue;
        let set = inside.get(trigger);
        if (pair.status === E.touchFound) {
          if (set === undefined) inside.set(trigger, (set = new Set()));
          if (set.has(other)) continue;
          set.add(other);
          const event = eventOf('enter');
          event.trigger = trigger.handle; event.other = other.handle;
        } else if (pair.status === E.touchLost) {
          if (set === undefined || !set.delete(other)) continue;
          if (set.size === 0) inside.delete(trigger);
          const event = eventOf('leave');
          event.trigger = trigger.handle; event.other = other.handle;
        }
      }
    }

    // ------------------------------------------------------------------------------------------
    // Stepping
    // ------------------------------------------------------------------------------------------

    /** Before a step or a query: bodies bound to objects get their shapes, and the drawn solids come up to the scene. */
    function prepare(forStep) {
      if (forStep || !walked) walk();
      for (const record of [...unshaped]) shapeFromObject(record);
      if (!forStep) return;
      // Bodies follow the objects they are bound to: kinematic ones as targets, static ones by teleport.
      for (const [object, record] of bound) {
        if (record.kind === 'dynamic') continue;
        object.updateWorldMatrix(true, false);
        object.matrixWorld.decompose(v3, q4, v3b);
        const [lp, lq] = record.last;
        if (v3.x === lp[0] && v3.y === lp[1] && v3.z === lp[2] && q4.x === lq[0] && q4.y === lq[1] && q4.z === lq[2] && q4.w === lq[3]) continue;
        const p = [v3.x, v3.y, v3.z], q = [q4.x, q4.y, q4.z, q4.w];
        if (record.kind === 'static') {
          record.actor.setGlobalPose(setPose(pose, p, q));
          record.position.set(p[0], p[1], p[2]);
          record.quaternion.set(q[0], q[1], q[2], q[3]);
          record.last = [p, q];
        } else {
          record.to = [p, q];
          moving.add(record);
        }
      }
    }

    function step(dt) {
      if (closed) throw new TypeError('physics.step: the world was closed');
      if (typeof dt !== 'number' || Number.isNaN(dt)) throw new TypeError('physics.step(dt): dt must be a number of seconds');
      dt = Math.min(MAX_DT, Math.max(0, dt));
      events.length = 0;
      used.contact = 0; used.enter = 0; used.broke = 0;
      for (const event of pending) events.push(event);
      pending.length = 0;
      prepare(true);
      // Where each kinematic thing goes from, for the substeps.
      for (const record of moving) {
        if (record.to === null) { moving.delete(record); continue; }
        if (record.from === null) {
          const g = record.actor.getGlobalPose();
          record.from = [[g.p.x, g.p.y, g.p.z], [g.q.x, g.q.y, g.q.z, g.q.w]];
        }
      }
      if (dt === 0) return events;
      const count = Math.max(1, Math.ceil(dt / SUBSTEP - 1e-9));
      const h = dt / count;
      for (let k = 1; k <= count; k++) {
        substep += 1;
        const t = k / count;
        for (const record of moving) {
          const [fp, fq] = record.from, [tp, tq] = record.to;
          q4.set(fq[0], fq[1], fq[2], fq[3]).slerp(q4b.set(tq[0], tq[1], tq[2], tq[3]), t);
          setVec(pose.p, fp[0] + (tp[0] - fp[0]) * t, fp[1] + (tp[1] - fp[1]) * t, fp[2] + (tp[2] - fp[2]) * t);
          pose.q.x = q4.x; pose.q.y = q4.y; pose.q.z = q4.z; pose.q.w = q4.w;
          record.actor.setKinematicTarget(pose);
        }
        for (const record of awake) {
          const pre = record.pre;
          const v = record.actor.getLinearVelocity(); pre[0] = v.x; pre[1] = v.y; pre[2] = v.z;
          const w = record.actor.getAngularVelocity(); pre[3] = w.x; pre[4] = w.y; pre[5] = w.z;
          const g = record.actor.getGlobalPose().p; pre[6] = g.x; pre[7] = g.y; pre[8] = g.z;
          record.preAt = substep;
          if (record.forced) {
            const f = record.force;
            record.actor.addForce(setVec(pv, f[0], f[1], f[2]), E.force, true);
            record.actor.addTorque(setVec(pv, f[3], f[4], f[5]), E.force, true);
          }
        }
        carry(h);
        pxScene.simulate(h);
        pxScene.fetchResults(true);
        if (broke) breaks();
      }
      after(dt);
      return events;
    }

    /**
     * Belts: a dynamic body that touches a drawn solid with a belt has its speed along the touching surface
     * brought towards the belt's, most of the way within a tenth of a second. A belt has no friction of its
     * own: this pull on the speed is all that holds what lies on it, the same everywhere on the belt, and it
     * turns nothing.
     */
    function carry(h) {
      const k = 1 - Math.exp(-h * 20);
      for (const [record, touching] of belts) {
        if (record.removed || touching.size === 0) { belts.delete(record); continue; }
        const v = record.actor.getLinearVelocity();
        let x = v.x, y = v.y, z = v.z;
        for (const [belt, n] of touching) {
          if (belt.belt === null) continue;
          const [bx, by, bz] = belt.belt;
          const bn = bx * n[0] + by * n[1] + bz * n[2];
          const vn = x * n[0] + y * n[1] + z * n[2];
          // Only along the surface: what is across it stays the body's.
          const dx = (bx - bn * n[0]) - (x - vn * n[0]);
          const dy = (by - bn * n[1]) - (y - vn * n[1]);
          const dz = (bz - bn * n[2]) - (z - vn * n[2]);
          x += dx * k; y += dy * k; z += dz * k;
        }
        record.actor.setLinearVelocity(setVec(pv, x, y, z), true);
        awake.add(record);
      }
    }

    /** Joints that broke in the substep: each said once. */
    function breaks() {
      broke = false;
      for (const record of joints) {
        if (record.broken || record.breaks === Infinity) continue;
        if (!record.joint.getConstraintFlags().isSet(E.broken)) continue;
        record.broken = true;
        const event = eventOf('broke');
        event.joint = record.handle;
      }
    }

    /** After the last substep: the handles and the objects bound to dynamic bodies take what the world says. */
    function after(dt) {
      for (const record of awake) {
        const actor = record.actor;
        const g = actor.getGlobalPose();
        record.position.set(g.p.x, g.p.y, g.p.z);
        record.quaternion.set(g.q.x, g.q.y, g.q.z, g.q.w);
        const v = actor.getLinearVelocity();
        record.velocity.set(v.x, v.y, v.z);
        const w = actor.getAngularVelocity();
        record.angularVelocity.set(w.x, w.y, w.z);
        if (record.object !== null) place(record.object, record.position, record.quaternion);
        if (record.forced) { record.force.fill(0); record.forced = false; }
        if (actor.isSleeping()) awake.delete(record);
      }
      // A kinematic body that is not moved in this step stands still.
      for (const record of kinematics) if (!moving.has(record)) { record.velocity.set(0, 0, 0); record.angularVelocity.set(0, 0, 0); }
      for (const record of moving) {
        record.from = null;
        if (record.kind === 'kinematic') {
          const [tp, tq] = record.to;
          record.velocity.set(tp[0] - record.position.x, tp[1] - record.position.y, tp[2] - record.position.z).divideScalar(dt);
          q4.set(tq[0], tq[1], tq[2], tq[3]).multiply(q4b.copy(record.quaternion).invert());
          if (q4.w < 0) q4.set(-q4.x, -q4.y, -q4.z, -q4.w);
          const angle = 2 * Math.acos(Math.min(1, q4.w)), s = Math.sqrt(Math.max(0, 1 - q4.w * q4.w));
          if (s > 1e-9) record.angularVelocity.set(q4.x / s, q4.y / s, q4.z / s).multiplyScalar(angle / dt);
          else record.angularVelocity.set(0, 0, 0);
          record.position.set(tp[0], tp[1], tp[2]);
          record.quaternion.set(tq[0], tq[1], tq[2], tq[3]);
          record.last = record.to;
        }
        record.to = null;
      }
      moving.clear();
    }

    // ------------------------------------------------------------------------------------------
    // Queries
    // ------------------------------------------------------------------------------------------

    const QUERY_OPTIONS = ['mask', 'ignore', 'triggers'];

    /** The query's filter, or null if it can meet nothing. Also the bodies to pass over. */
    function queryOf(given, what) {
      const o = optionsOf(given, what, QUERY_OPTIONS);
      const mask = maskOf(o.mask, `${what}({ mask })`);
      if (o.triggers !== undefined && typeof o.triggers !== 'boolean') throw new TypeError(`${what}({ triggers }) must be true or false`);
      let ignore = null;
      if (o.ignore !== undefined && o.ignore !== null) {
        const list = Array.isArray(o.ignore) ? o.ignore : [o.ignore];
        ignore = new Set(list.map((b) => {
          const record = b instanceof Body ? Body.record(b) : null;
          if (record === null) throw new TypeError(`${what}({ ignore }) takes a body or an array of bodies`);
          return record;
        }));
      }
      if (mask === 0) return null;
      query.data.word0 = mask;
      query.data.word1 = o.triggers === true ? mask : 0;
      query.data.word2 = 0;
      query.data.word3 = 0;
      return { ignore };
    }

    function hitOf(record, position, normal, distance) {
      return {
        body: record.body ? record.body.handle : null,
        shape: record.handle,
        object: record.body ? record.body.object : record.drawn ? record.drawn.object : null,
        point: position,
        normal,
        distance,
      };
    }

    /** The nearest of a result's hits that is not passed over, as a hit, or null. */
    function nearest(result, ignore, faceAgainst) {
      let best = null, bestDistance = Infinity, point = null, normal = null;
      const n = result.getNbAnyHits();
      for (let i = 0; i < n; i++) {
        const hit = result.getAnyHit(i);
        if (hit.distance >= bestDistance) continue;
        const record = shapesByPtr.get(hit.shape.ptr);
        if (record === undefined || (ignore !== null && record.body !== null && ignore.has(record.body))) continue;
        best = record; bestDistance = hit.distance;
        const p = hit.position, nn = hit.normal;
        point = [p.x, p.y, p.z];
        normal = [nn.x, nn.y, nn.z];
      }
      if (best === null) return null;
      if (faceAgainst && normal[0] * faceAgainst[0] + normal[1] * faceAgainst[1] + normal[2] * faceAgainst[2] > 0) {
        normal[0] = -normal[0]; normal[1] = -normal[1]; normal[2] = -normal[2];
      }
      return hitOf(best, point, normal, bestDistance);
    }

    function raycast(origin, dir, far, given) {
      if (closed) throw new TypeError('physics.raycast: the world was closed');
      const o = vec(origin, 'physics.raycast(origin)');
      const d = direction(dir, 'physics.raycast(origin, direction)');
      const length = far === undefined ? 1000 : positive(far, 'physics.raycast(origin, direction, far)');
      const filtered = queryOf(given, 'physics.raycast');
      if (filtered === null) return null;
      prepare(false);
      rays.clear();
      if (!pxScene.raycast(setVec(pv, o[0], o[1], o[2]), setVec(pv2, d[0], d[1], d[2]), length, rays, rayFlags, query)) return null;
      return nearest(rays, filtered.ignore, d);
    }

    /** A query's shape, posed: { geometry, pose } with what frees it. */
    function queryShapeOf(spec, position, quaternion, what) {
      if (spec === null || typeof spec !== 'object') throw new TypeError(`${what} takes { box }, { sphere } or { capsule }`);
      const names = Object.keys(spec);
      if (names.length !== 1 || !['box', 'sphere', 'capsule'].includes(names[0])) throw new TypeError(`${what} takes one of { box: [hx, hy, hz] }, { sphere: r }, { capsule: [r, halfHeight] }`);
      const made = geometryOf(names[0], spec[names[0]], what);
      const p = vec(position, `${what}(shape, position)`);
      const q = quaternion === undefined || quaternion === null ? [0, 0, 0, 1] : quat(quaternion, `${what}(shape, position, quaternion)`);
      q4.set(q[0], q[1], q[2], q[3]);
      if (made.turn) q4.multiply(made.turn);
      setPose(pose, p, [q4.x, q4.y, q4.z, q4.w]);
      return made;
    }

    function sweep(spec, position, quaternion, dir, far, given) {
      if (closed) throw new TypeError('physics.sweep: the world was closed');
      const d = direction(dir, 'physics.sweep(shape, position, quaternion, direction)');
      const length = far === undefined ? 1000 : positive(far, 'physics.sweep(shape, position, quaternion, direction, far)');
      const filtered = queryOf(given, 'physics.sweep');
      // What is drawn is brought into the world first: that uses the pose the question is then given.
      if (filtered !== null) prepare(false);
      const made = queryShapeOf(spec, position, quaternion, 'physics.sweep');
      try {
        if (filtered === null) return null;
        sweeps.clear();
        if (!pxScene.sweep(made.geometry, pose, setVec(pv2, d[0], d[1], d[2]), length, sweeps, sweepFlags, query)) return null;
        return nearest(sweeps, filtered.ignore, null);
      } finally { made.free(); }
    }

    function overlap(spec, position, quaternion, given) {
      if (closed) throw new TypeError('physics.overlap: the world was closed');
      const filtered = queryOf(given, 'physics.overlap');
      // What is drawn is brought into the world first: that uses the pose the question is then given.
      if (filtered !== null) prepare(false);
      const made = queryShapeOf(spec, position, quaternion, 'physics.overlap');
      try {
        if (filtered === null) return [];
        overlaps.clear();
        if (!pxScene.overlap(made.geometry, pose, overlaps, query)) return [];
        const hits = [];
        const n = overlaps.getNbAnyHits();
        for (let i = 0; i < n; i++) {
          const record = shapesByPtr.get(overlaps.getAnyHit(i).shape.ptr);
          if (record === undefined || (filtered.ignore !== null && record.body !== null && filtered.ignore.has(record.body))) continue;
          hits.push(hitOf(record, null, null, 0));
        }
        return hits;
      } finally { made.free(); }
    }

    // ------------------------------------------------------------------------------------------
    // The world as a whole
    // ------------------------------------------------------------------------------------------

    function makeGround() {
      // A plane of PhysX faces +x: turned a quarter about z, it faces up, at y = 0.
      setPose(pose, [0, 0, 0], [0, 0, Math.SQRT1_2, Math.SQRT1_2]);
      const actor = sdk.createRigidStatic(pose);
      const geometry = new P.PxPlaneGeometry();
      const record = { handle: null, body: null, drawn: null, ground: true, trigger: false, shape: null };
      makeShape(actor, geometry, material(0.5, 0), false, 1, ALL, KIND.GROUND, null, record);
      P.destroy(geometry);
      pxScene.addActor(actor);
      return { actor, record };
    }

    function setGravity(value) {
      const g = vec(value, 'physics.gravity');
      pxScene.setGravity(setVec(pv, g[0], g[1], g[2]));
      for (const record of bodies) if (record.kind === 'dynamic') { record.actor.wakeUp(); awake.add(record); }
    }

    let started = false;
    const physics = {
      /** What ./mv.js awaits with the program's options before `physics.start()` resolves. */
      start(given) {
        if (started) return;
        const o = optionsOf(given, 'physics.start', ['gravity', 'ground']);
        if (o.ground !== undefined && typeof o.ground !== 'boolean') throw new TypeError('physics.start({ ground }) must be true or false');
        if (o.gravity !== undefined) setGravity(o.gravity);
        started = true;
        if (o.ground !== false) ground = makeGround();
      },
      body: (kind, options) => makeBody(kind, options),
      joint: (kind, a, b, options) => makeJoint(kind, a, b, options),
      step,
      raycast,
      sweep,
      overlap,
      get gravity() { const g = pxScene.getGravity(); return [g.x, g.y, g.z]; },
      set gravity(value) { setGravity(value); },
    };

    function close() {
      if (closed) return;
      for (const record of [...joints]) removeJoint(record);
      for (const record of [...bodies]) removeBody(record);
      for (const record of drawn.values()) unbuild(record);
      drawn.clear();
      if (ground) { pxScene.removeActor(ground.actor); shapesByPtr.delete(ground.record.shape.ptr); ground.actor.release(); ground = null; }
      closed = true;
      pxScene.release();
      for (const made of materials.values()) made.release();
      materials.clear();
      for (const entry of cooked.values()) entry.mesh.release();
      cooked.clear();
      P.destroy(callbacks);
      P.destroy(shader);
      P.destroy(dispatcher);
      for (const made of owned) P.destroy(made);
    }

    /** What the world holds: for tests. */
    function counts() {
      if (closed) return { actors: 0, bodies: 0, shapes: 0, joints: 0, drawn: 0, meshes: 0, materials: 0 };
      return {
        actors: pxScene.getNbActors(typeFlags),
        bodies: bodies.size,
        shapes: shapesByPtr.size,
        joints: pxScene.getNbConstraints(),
        drawn: drawn.size,
        meshes: cooked.size,
        materials: materials.size,
      };
    }

    return { physics, isDynamicObject, close, counts };
  };

  /** What one module is made into once: its foundation, its SDK with the joints' extensions, and how meshes are cooked. */
  function moduleOf(P) {
    let made = MODULES.get(P);
    if (made !== undefined) return made;
    const allocator = new P.PxDefaultAllocator();
    const errors = new P.PxDefaultErrorCallback();
    const foundation = P.CreateFoundation(P.PHYSICS_VERSION, allocator, errors);
    if (!foundation || !foundation.ptr) throw new Error('physics: PhysX would not start (this module has a foundation of somebody else\'s)');
    const scale = new P.PxTolerancesScale();
    const sdk = P.CreatePhysics(P.PHYSICS_VERSION, foundation, scale);
    P.InitExtensions(sdk);
    const cooking = new P.PxCookingParams(scale);
    made = { sdk, cooking };
    MODULES.set(P, made);
    return made;
  }

  /** The numbers of PhysX's enumerations this file uses, read once. */
  function enums(P) {
    const pair = P.PxPairFlagEnum, query = P.PxQueryFlagEnum, hit = P.PxHitFlagEnum;
    return {
      identity: P.PxIDENTITYEnum.PxIdentity,
      kill: P.PxFilterFlagEnum.eKILL, keepPair: P.PxFilterFlagEnum.eDEFAULT,
      attrKinematic: P.PxFilterObjectFlagEnum.eKINEMATIC, attrTrigger: P.PxFilterObjectFlagEnum.eTRIGGER,
      keep: P.PxPairFilteringModeEnum.eKEEP,
      contactDefault: pair.eCONTACT_DEFAULT, triggerDefault: pair.eTRIGGER_DEFAULT, touchFound: pair.eNOTIFY_TOUCH_FOUND,
      touchLost: pair.eNOTIFY_TOUCH_LOST, contactPoints: pair.eNOTIFY_CONTACT_POINTS, ccdContact: pair.eDETECT_CCD_CONTACT,
      qStatic: query.eSTATIC, qDynamic: query.eDYNAMIC, qNoBlock: query.eNO_BLOCK,
      hDefault: hit.eDEFAULT, hBothSides: hit.eMESH_BOTH_SIDES,
      sSimulation: P.PxShapeFlagEnum.eSIMULATION_SHAPE, sQuery: P.PxShapeFlagEnum.eSCENE_QUERY_SHAPE, sTrigger: P.PxShapeFlagEnum.eTRIGGER_SHAPE,
      removed0: P.PxContactPairFlagEnum.eREMOVED_SHAPE_0, removed1: P.PxContactPairFlagEnum.eREMOVED_SHAPE_1,
      removedTrigger: P.PxTriggerPairFlagEnum.eREMOVED_SHAPE_TRIGGER, removedOther: P.PxTriggerPairFlagEnum.eREMOVED_SHAPE_OTHER,
      force: P.PxForceModeEnum.eFORCE, impulse: P.PxForceModeEnum.eIMPULSE,
      kinematic: P.PxRigidBodyFlagEnum.eKINEMATIC, bodyCcd: P.PxRigidBodyFlagEnum.eENABLE_CCD,
      noGravity: P.PxActorFlagEnum.eDISABLE_GRAVITY, sleepNotifies: P.PxActorFlagEnum.eSEND_SLEEP_NOTIFIES,
      sceneCcd: P.PxSceneFlagEnum.eENABLE_CCD, tgs: P.PxSolverTypeEnum.eTGS,
      aStatic: P.PxActorTypeFlagEnum.eRIGID_STATIC, aDynamic: P.PxActorTypeFlagEnum.eRIGID_DYNAMIC,
      broken: P.PxConstraintFlagEnum.eBROKEN,
      revoluteLimit: P.PxRevoluteJointFlagEnum.eLIMIT_ENABLED, revoluteDrive: P.PxRevoluteJointFlagEnum.eDRIVE_ENABLED,
      sphericalLimit: P.PxSphericalJointFlagEnum.eLIMIT_ENABLED,
      distanceMin: P.PxDistanceJointFlagEnum.eMIN_DISTANCE_ENABLED, distanceMax: P.PxDistanceJointFlagEnum.eMAX_DISTANCE_ENABLED,
      distanceSpring: P.PxDistanceJointFlagEnum.eSPRING_ENABLED,
      d6X: P.PxD6AxisEnum.eX, d6Free: P.PxD6MotionEnum.eFREE, d6Limited: P.PxD6MotionEnum.eLIMITED, driveX: P.PxD6DriveEnum.eX,
      combineMin: P.PxCombineModeEnum.eMIN,
      computeConvex: P.PxConvexFlagEnum.eCOMPUTE_CONVEX, mDoubleSided: P.PxMeshGeometryFlagEnum.eDOUBLE_SIDED,
      lockLX: P.PxRigidDynamicLockFlagEnum.eLOCK_LINEAR_X, lockLY: P.PxRigidDynamicLockFlagEnum.eLOCK_LINEAR_Y, lockLZ: P.PxRigidDynamicLockFlagEnum.eLOCK_LINEAR_Z,
      lockAX: P.PxRigidDynamicLockFlagEnum.eLOCK_ANGULAR_X, lockAY: P.PxRigidDynamicLockFlagEnum.eLOCK_ANGULAR_Y, lockAZ: P.PxRigidDynamicLockFlagEnum.eLOCK_ANGULAR_Z,
    };
  }
})();

// What the page does to the picture of an interior between drawing it and the program's own last steps:
// contact shadows (`post.ao`) and smooth edges (`post.antialias`), and how a table reads the depth of
// the scene (`sceneDepth`, `scenePosition`).
//
// All of it works on the finished picture and its depth, and none of it on the scene: no material is
// built otherwise because of it, nothing is drawn twice, and the four samples a pixel that smooth the
// outlines of things stay on. The scene's depth has four samples a pixel too, which the passes here
// cannot read as they need to. So `Flat` copies one sample a pixel into a depth of its own, and writes
// beside it how far each pixel has moved on the screen since the last picture.
//
// That movement is the camera's alone: it is worked out from the depth and where the camera was, and
// knows nothing of a thing that moves by itself. Smoothing over time would leave a trail behind such
// a thing if it trusted the last picture there. three's node does not: it throws a pixel's past away where
// something else was before, and holds what is left to the colours around the pixel now.
import * as THREE from 'three/webgpu';
import {
  add, cameraProjectionMatrixInverse, cameraWorldMatrix, exp, float, Fn, getViewPosition, interleavedGradientNoise, mix, passTexture, pow,
  reference, renderGroup, rtt, screenCoordinate, screenUV, smoothstep, texture, uniform, uv, vec2, vec4, viewportDepthTexture, vogelDiskSample,
} from 'three/tsl';
import { ao as occlusionOf } from 'three/addons/tsl/display/GTAONode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { depthAwareBlur } from 'three/addons/tsl/display/depthAwareBlur.js';

/** A node as this file handles one: three's typings for chained nodes are looser than what it builds. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyNode = any;

/** The place in the camera's own frame of what a depth of the picture says is at `at`. */
const place = (at: AnyNode, depth: AnyNode, inverse: AnyNode): AnyNode => (getViewPosition as AnyNode)(at, depth, inverse);

/** How far off along the view, in metres, and where in the scene what a pixel shows is: the pixel's own, or the one at a place on the screen. */
export interface Sight {
  depth(at: AnyNode | null): AnyNode;
  position(at: AnyNode | null): AnyNode;
}

/**
 * For a surface: what is drawn already behind this pixel, read at `at` on the screen (null: at the pixel
 * itself). three copies the depth before it draws the first thing that reads it, and it draws the
 * transparent things after all the others: so a transparent surface reads every opaque thing.
 */
export const behind: Sight = {
  depth(at: AnyNode | null): AnyNode {
    const where = at ?? screenUV;
    return place(where, copied(where), cameraProjectionMatrixInverse).z.negate();
  },
  position(at: AnyNode | null): AnyNode {
    const where = at ?? screenUV;
    return (cameraWorldMatrix as AnyNode).mul(vec4(place(where, copied(where), cameraProjectionMatrixInverse), 1)).xyz;
  },
};

/** One copy of the depth, of floats where the depth runs from far to near (`ClientGraphics`): the picture's own is then of floats, and a copy must be what it copies. */
let floats: THREE.DepthTexture | null = null;
const copied = (where: AnyNode): AnyNode => (Fn as AnyNode)((_: unknown, builder: AnyNode) => {
  if (builder.renderer.reversedDepthBuffer === true) floats ??= Object.assign(new THREE.DepthTexture(1, 1), { type: THREE.FloatType });
  return (viewportDepthTexture as AnyNode)(where, null, builder.renderer.reversedDepthBuffer === true ? floats : null).r;
})();

/**
 * How far the pattern of a soft shadow's edge is turned this picture. three's filter reads a shadow's map five
 * times a pixel, around a ring turned by the pixel's place on the screen: the edge is then speckled, the
 * same in every picture. Where the edges are smoothed over time (`post.antialias`) the ring turns from one
 * picture to the next as well, and the speckles are smoothed away; otherwise it stays where three has it.
 */
export const shadowTurn = uniform(0);

const shadowSizes = new WeakMap<THREE.LightShadow, { side: AnyNode; radius: AnyNode }>();

/** three's filter of a shadow with soft edges (`PCFShadowMap`), with its ring turned by `shadowTurn`. For the shadows of spot and directional lights. */
export const softShadow = (Fn as AnyNode)(({ depthTexture, shadowCoord, shadow, depthLayer }: AnyNode) => {
  let sizes = shadowSizes.get(shadow);
  if (!sizes) {
    sizes = { side: (reference as AnyNode)('mapSize', 'vec2', shadow).setGroup(renderGroup), radius: (reference as AnyNode)('radius', 'float', shadow).setGroup(renderGroup) };
    shadowSizes.set(shadow, sizes);
  }
  const reach = sizes.radius.mul(vec2(1).div(sizes.side));
  const turn = (interleavedGradientNoise as AnyNode)((screenCoordinate as AnyNode).xy.add(shadowTurn)).mul(Math.PI * 2);
  const lit = (at: number): AnyNode => {
    let depth: AnyNode = (texture as AnyNode)(depthTexture, shadowCoord.xy.add((vogelDiskSample as AnyNode)(at, 5, turn).mul(reach)));
    if (depthTexture.isArrayTexture) depth = depth.depth(depthLayer);
    return depth.compare(shadowCoord.z);
  };
  return (add as AnyNode)(lit(0), lit(1), lit(2), lit(3), lit(4)).mul(1 / 5);
});

/** For the final colour: the same of the whole picture, drawn through `eye` with the depth `depth`. */
export function picture(depth: AnyNode, eye: THREE.PerspectiveCamera): Sight {
  const inverse = uniform(eye.projectionMatrixInverse), world = uniform(eye.matrixWorld);
  const at = (where: AnyNode | null): AnyNode => place(where ?? screenUV, depth.sample(where ?? screenUV).r, inverse);
  return { depth: (where) => at(where).z.negate(), position: (where) => (world as AnyNode).mul(vec4(at(where), 1)).xyz };
}

const size = new THREE.Vector2();
const quad = new THREE.QuadMesh(undefined as AnyNode);
let state: ReturnType<typeof THREE.RendererUtils.resetRendererState> | undefined;

/** The scene's depth with one sample a pixel, and the movement of each pixel over the screen since the last picture. */
class Flat extends THREE.Node {
  private readonly target = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, format: THREE.RGFormat, depthTexture: new THREE.DepthTexture(1, 1, THREE.FloatType) });
  private readonly material = new THREE.NodeMaterial();
  private readonly toWorld = uniform(new THREE.Matrix4());
  private readonly now = uniform(new THREE.Matrix4());
  private readonly before = uniform(new THREE.Matrix4());
  private looked = false;
  readonly depth: AnyNode;
  readonly motion: AnyNode;

  constructor(private readonly source: AnyNode, private readonly eye: THREE.PerspectiveCamera, private readonly scale: number) {
    super('vec4');
    this.updateBeforeType = THREE.NodeUpdateType.FRAME;
    this.target.texture.minFilter = this.target.texture.magFilter = THREE.NearestFilter;
    this.depth = (passTexture as AnyNode)(this, this.target.depthTexture);
    this.motion = (passTexture as AnyNode)(this, this.target.texture);
    this.material.name = 'flat depth';
    this.material.depthTest = false;
    this.material.depthWrite = true;
  }

  /** Takes where the camera stands for the next picture, before the smoothing moves it by a part of a pixel. */
  look(): void {
    this.before.value.copy(this.now.value);
    this.now.value.multiplyMatrices(this.eye.projectionMatrix, this.eye.matrixWorldInverse);
    if (!this.looked) this.before.value.copy(this.now.value);
    this.looked = true;
  }

  override setup(builder: AnyNode): AnyNode {
    this.source.build(builder);
    const raw = this.source.sample(uv()).r;
    const there = (this.toWorld as AnyNode).mul(vec4(place(uv(), raw, uniform(this.eye.projectionMatrixInverse)), 1));
    const on = (matrix: AnyNode): AnyNode => { const clip = matrix.mul(there); return clip.xy.div(clip.w); };
    this.material.depthNode = raw;
    this.material.fragmentNode = vec4(on(this.now).sub(on(this.before)), 0, 1);
    this.material.needsUpdate = true;
    return this.motion;
  }

  override updateBefore(frame: AnyNode): undefined {
    const { renderer } = frame;
    this.toWorld.value.copy(this.eye.matrixWorld);
    renderer.getDrawingBufferSize(size);
    this.target.setSize(Math.max(1, Math.floor(size.width * this.scale)), Math.max(1, Math.floor(size.height * this.scale)));
    state = THREE.RendererUtils.resetRendererState(renderer, state as AnyNode);
    renderer.setRenderTarget(this.target);
    quad.material = this.material;
    quad.render(renderer);
    THREE.RendererUtils.restoreRendererState(renderer, state as AnyNode);
  }

  override dispose(): void {
    super.dispose();
    this.target.dispose();
    this.material.dispose();
  }
}

export interface Lens {
  /** The picture after them. */
  readonly color: AnyNode;
  /** What `picture` gives, as still as that picture is. */
  readonly sight: Sight;
  /** How dark the contact shadows are, and how far in metres a thing casts one. */
  set(intensity: number, radius: number): void;
  /** Once before each picture, after `eye` was given its place and its lens. */
  look(): void;
  dispose(): void;
}

/**
 * Contact shadows, smooth edges or both, over the colour and the depth of a scene drawn through `eye`. The fog is the
 * scene's: what it hides has no contact shadow.
 */
export function createLens(color: AnyNode, depth: AnyNode, eye: THREE.PerspectiveCamera, want: { ao: boolean; antialias: boolean; fog: THREE.Fog | THREE.FogExp2 | null }): Lens {
  const intensity = uniform(1);
  const made: { dispose(): void }[] = [];
  const far = (at: AnyNode): AnyNode => place(at, depth.sample(at).r, uniform(eye.projectionMatrixInverse)).z.negate();
  let shade: AnyNode = null;
  let light: AnyNode = float(1);
  if (want.ao) {
    // At half the picture's size, from a depth of that size, then smoothed along its rows and its
    // columns without crossing from a near thing to a far one. three's node can halve its picture
    // itself, but then it takes the nearest of four depths for a pixel, and a wall seen from its side is striped.
    const half = new Flat(depth, eye, 0.5);
    shade = occlusionOf(half.depth, null as AnyNode, eye);
    const own = shade.setSize;
    shade.setSize = (width: number, height: number) => own.call(shade, Math.max(1, Math.floor(width / 2)), Math.max(1, Math.floor(height / 2)));
    shade.useTemporalFiltering = want.antialias;
    const dark = shade.getTextureNode(), step = vec2(1).div(vec2(dark.size()));
    const smooth = (from: AnyNode, way: AnyNode, by: AnyNode): AnyNode => (depthAwareBlur as AnyNode)(from, by, way, eye, 6, shade.radius);
    const rows = rtt(Fn((_: unknown, builder: AnyNode) => { half.depth.build(builder); return vec4(smooth(dark, vec2(step.x, 0), half.depth), 0, 0, 1); })(), null as AnyNode, null as AnyNode, { resolutionScale: 0.5, depthBuffer: false });
    light = pow(smooth(rows, vec2(0, step.y), depth).clamp(0, 1), intensity);
    const { fog } = want;
    if (fog) {
      const hidden = fog instanceof THREE.Fog
        ? smoothstep(uniform(0).onRenderUpdate(() => fog.near), uniform(1).onRenderUpdate(() => fog.far), far(uv()))
        : (() => { const thick = far(uv()).mul(uniform(0).onRenderUpdate(() => fog.density)); return float(1).sub(exp(thick.mul(thick).negate())); })();
      light = mix(light, float(1), hidden);
    }
    made.push(half, shade, rows as AnyNode);
  }
  // Beside the colour, one over the distance: smoothed with it, so that a fog the last steps make of it is still at the outlines.
  const shaded = rtt(Fn((_: unknown, builder: AnyNode) => {
    depth.build(builder);
    return vec4(color.sample(uv()).rgb.mul(light), float(1).div(far(uv()).max(0.001)));
  })(), null as AnyNode, null as AnyNode, { depthBuffer: false });
  made.push(shaded as AnyNode);
  let flat: Flat | null = null;
  let out: AnyNode = shaded;
  if (want.antialias) {
    flat = new Flat(depth, eye, 1);
    const steady = traa(shaded, flat.depth, flat.motion, eye);
    // three writes a 1 over the alpha of a material that is blended as an opaque one is, and the alpha is the distance here.
    (steady as AnyNode)._resolveMaterial.blending = THREE.NoBlending;
    made.push(flat, steady);
    out = (steady as AnyNode).getTextureNode();
  }
  // Read from the distance that was smoothed with the colour, along a line of sight that does not move with the smoothing's own steps.
  const inverse = uniform(new THREE.Matrix4()), world = uniform(eye.matrixWorld);
  const distance = (at: AnyNode | null): AnyNode => float(1).div(out.sample(at ?? screenUV).a.max(1e-6));
  const sight: Sight = {
    depth: distance,
    position(at) {
      const line = place(at ?? screenUV, float(0.5), inverse).toVar();
      return (world as AnyNode).mul(vec4(line.mul(distance(at).div(line.z.negate())), 1)).xyz;
    },
  };
  return {
    color: vec4(out.rgb, 1),
    sight,
    set(dark, radius) {
      intensity.value = dark;
      if (shade) { shade.radius.value = radius; shade.thickness.value = radius; }
    },
    look() {
      inverse.value.copy(eye.projectionMatrixInverse);
      flat?.look();
    },
    dispose() { for (const one of made) one.dispose(); },
  };
}

// Handwritten neighbourhood for comparing materials and detail levels.
// All measurements in metres in the block's own frame.
import { CELL_SIZE } from 'mv-engine/extras/world/grid.ts';
import 'mv-engine/sandbox/inside/writer.js';
const { MeshBuilder } = globalThis.__mv_writer;
import { readShapes } from 'mv-engine/extras/block/ExteriorShapes.ts';
import { pack, unpack } from 'mv-engine/extras/block/FacadePreview.ts';

const pearl = 0x8092ae, bronze = 0xac7961, dark = 0x263247, blue = 0x345577;
const lights = [0xffbd77, 0x85e9f1, 0xffaf86, 0xffe3aa, 0xb0bbff, 0x9cceff];

function building(style, height, light) {
  const w = new MeshBuilder();
  const box = (x,y,z,sx,sy,sz,c,mat) => w.box(x,y,z,sx,sy,sz,c,mat);
  const drum = (y,h,r,b,c,mat) => w.cylinder([0,y,0],[0,y+h,0],r,b,c,mat);
  const h = height;
  box(0,.45,0,32,.9,30,dark,'metal');
  box(0,3,0,26,4.5,24,blue,'glass');
  box(0,5.4,0,30,.45,27,pearl,'metal');
  for (let x=-12; x<=12; x+=3) {
    box(x,3,12.5,.22,4.4,.35,bronze,'metal');
    box(x,4.9,12.73,.16,.38,.1,light,'emissive');
  }
  for (const sign of [-1,1]) {
    box(13.15*sign,4.7,0,.22,.12,24,light,'emissive');
    for (let z=-11; z<=11; z+=2) box(13.2*sign,2.8,z,.25,4.1,.22,pearl,'metal');
  }
  if (style===0) {
    // Crown and mast above three interlocking wings.
    for (let i=0; i<3; i++) {
      const top = h-8-i*7, x = (i-1)*7;
      box(x,(top+5)/2,i,6.9,top-5,17,light,'windows');
      box(x,top+.2,i,7.15,.4,17.4,light,'emissive');
      for (const edge of [-3.3,3.3]) box(x+edge,(top+5)/2,i+8.6,.18,top-5,.3,pearl,'metal');
    }
    box(-7,h-6,0,4,4,8,blue,'glass');
    w.cylinder([-7,h-4,0],[-7,h,0],.21,0,light,'emissive');
  } else if (style===1) {
    // A cylindrical hotel, with cantilevered balconies.
    drum(5,h-10,10,10,light,'windows');
    for (let y=6; y<h-5; y+=3.15) drum(y,.26,10.9,10.9,pearl,'metal');
    drum(h-5,3.4,8,8,blue,'glass');
    drum(h-1.6,.6,10,10,light,'emissive');
    drum(h-1,.9,10,8,bronze,'metal');
  } else if (style===2) {
    // Observing deck and dome over a splayed support.
    drum(5,h-19,7,3,pearl,'metal');
    drum(h-14,3,5,13,bronze,'metal');
    drum(h-11,3.2,13,13,light,'windows');
    drum(h-7.8,.42,13.5,13.5,light,'emissive');
    w.ellipsoid([0,h-7.3,0],[9,7,9],0x7492af,'glass');
    for (const x of [-1,1]) for (const z of [-1,1]) {
      w.beam([x*11,5,z*10],[x*4,h-14,z*4],.48,.75,pearl,'metal');
    }
  } else if (style===3) {
    // Chamfered glass prism with a cut-back penthouse.
    const plan = [[-12,-9],[3,-11],[12,-2],[12,7],[6,11],[-8,11],[-12,6]];
    w.extrusion(plan,5,h-6,light,'windows');
    w.extrusion(plan,h-6,h-5.7,light,'emissive');
    w.extrusion(plan.map(([x,z])=>[x*.74,z*.74]),h-5.7,h,blue,'glass');
    for (const [x,z] of plan) box(x,h/2,z,.32,h-10,.32,pearl,'metal');
  } else if (style===4) {
    // Twin pylons linked by an enclosed sky bridge.
    for (const x of [-8,8]) {
      box(x,h/2,0,7,h,19,light,'windows');
      box(x,h-1,0,7.2,.75,19.2,light,'emissive');
      box(x+2,h/2,10,.52,h,.7,pearl,'metal');
    }
    box(0,h*.66,0,10,5,13,blue,'glass');
    box(0,h*.66-2.5,0,10,.24,13,light,'emissive');
    for (let i=0; i<4; i++) {
      w.beam([-4.5+i*2.25,h*.66-2.35,6.6],[-2.25+i*2.25,h*.66+2.35,6.6],.16,.25,pearl,'metal');
    }
  } else {
    // Tiers of concrete eaves over a recessed lantern.
    for (let i=0; i<4; i++) {
      const side=25-i*4, rise=(h-11)/4, base=5+i*rise;
      box(0,base+rise/2,0,side-2,rise,side-2,light,'windows');
      box(0,base+rise,0,side,.72,side,bronze,'matte');
      box(0,base+rise-.46,0,side-.2,.16,side-.2,light,'emissive');
    }
    drum(h-6,6,5,0,pearl,'metal');
  }
  for (const x of [-14,14]) {
    box(x,1.2,13,2,.7,2,dark,'matte');
    w.cylinder([x,1,13],[x,4.3,13],.2,.12,bronze,'metal');
    w.ellipsoid([x,4.6,13],[1.45,2,1.45],0x397469,'matte');
  }
  return new Uint8Array(w.finish().buffer);
}

const columns = 40, rows = 25, pitch = CELL_SIZE;

// Fit the near edge of the whole site. Face along the long axis in portrait.
export function overview(aspect, fov) {
  const portrait = aspect < 1;
  const halfWidth = (portrait ? rows : columns)*pitch/2;
  const halfDepth = (portrait ? columns : rows)*pitch/2;
  const slope = Math.tan(fov*Math.PI/360);
  const rise = .8, run = .6;
  const distance = halfDepth*run + 64*rise + Math.max(
    halfWidth/(slope*aspect*.94), (halfDepth*rise+64*run)/(slope*.79));
  const z = -rows*pitch/2;
  const eye = portrait ? [distance*run,distance*rise,z] : [0,distance*rise,z+distance*run];
  return [eye,[0,0,z]];
}

export function district() {
  const plots = [];
  // Keep the original central eight streets for the close camera presets.
  let seed = 7753;
  const random = () => ((seed = (Math.imul(1664525,seed) + 1013904223) >>> 0)/4294967296);
  for (let i=0; i<rows; i++) for (let column=0; column<columns; column++) {
    const j = column - (columns-8)/2;
    const original = i < 8 && j >= 0 && j < 8;
    const k = i*8+j;
    const x = (j-3.5)*pitch, z = -(i+.5)*pitch;
    const style = original ? (i*11+j*7+4)%6 : Math.floor(random()*6);
    const h = !original ? 28+Math.floor(random()*37)
      : i===0 ? [48,36,41,29,38,31,35,49][j] : 32+(k*31+i*9)%33;
    const light = lights[original ? (k*17+i*4)%lights.length : Math.floor(random()*lights.length)];
    const size = [36,h,34];
    const { shapes, triangles } = readShapes(building(style,h,light),size);
    const preview = pack(shapes,size);
    plots.push({x,z,size,triangles,bytes:preview.length,levels:[
      unpack(preview.subarray(0,36),size), unpack(preview,size), shapes,
    ]});
  }
  return plots;
}

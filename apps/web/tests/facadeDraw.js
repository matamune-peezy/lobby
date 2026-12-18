// Feed the real stage and exterior manager with local data. The study owns
// only a camera and test inputs. It needs no world connection or block code.
import * as T from 'three/webgpu';
import { ClientStage } from 'mv-engine/systems/ClientStage.ts';
import { ClientOutsides } from 'mv-engine/systems/ClientOutsides.ts';

export function prepare(plots) {
  const world = {graphics:{rig:new T.Group()}, entities:{blocks:new Map()}};
  const stage = world.stage = new ClientStage(world);
  world.outsides = new ClientOutsides(world);
  stage.init();
  for (const [number,plot] of plots.entries()) {
    const { x,z,size:[w,h,d] } = plot;
    const site = {min:{x:x-w/2,z:z-d/2}, size:{x:w,y:h,z:d}};
    const host = String(number+1);
    if (plot.placed) {
      world.entities.blocks.set(host,site);
      world.outsides.set(host,plot.placed);
      continue;
    }
    const [far,medium,full] = plot.levels;
    world.outsides.preview(host,site,far,medium);
    world.outsides.shapes(host,full);
  }
  return stage;
}

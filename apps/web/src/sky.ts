// Start the bake alongside the world download. The two renderers upload the same pixels.
import { bakeSky, type SkyPixels } from 'mv-engine/extras/world/sky';
import SkyWorker from './skyWorker?worker&inline';

export const sky = new Promise<SkyPixels>((resolve, reject) => {
  const worker = new SkyWorker();
  worker.onmessage = ({ data }) => {
    worker.terminate();
    resolve(data);
  };
  worker.onerror = () => {
    worker.terminate();
    reject();
  };
}).catch(() => bakeSky()); // The street still works where workers are disabled.

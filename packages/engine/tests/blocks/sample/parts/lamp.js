import { palette } from './palette.js';

export function lamp(mesh) {
  mesh.cylinder([0,.1,0], [0,1.55,0], .08, .08, 0x647289, 'metal');
  mesh.ellipsoid([0,1.8,0], [.34,.34,.34], palette.amber, 'emissive');
}

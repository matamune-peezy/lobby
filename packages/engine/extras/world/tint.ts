// The colour that stands for a person: taken from their identity, so the same person has the same
// colour for everyone, and what belongs to them (their avatar, their block) can be told by it.

import * as THREE from 'three';

// Read a fraction of the colour wheel from two bytes of the hex identity.
export function identityHue(identity: string, offset = 0): number {
  return (parseInt(identity.slice(offset, offset + 4), 16) || 0) / 65536;
}

/** The colour of the identity written in hex, as 0xRRGGBB. */
export function identityTint(identity: string): number {
  return new THREE.Color().setHSL(identityHue(identity), 1, 0.6).getHex();
}

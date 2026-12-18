// The engine's types that the command line is written against, under the names this package uses. They
// are declared in `packages/engine/systems/HostBlock.ts`, which is where what each of them promises is written, and
// are only passed on here, so that the rest of `apps/host` names the engine in one place.

export type {
  Box,
  Checked,
  FolderCheck,
  FolderFormat,
  FolderReading,
  FolderSource,
  Look,
  Outcome,
  Outside,
  Placed,
  Placing,
  Unusable,
} from '../../../packages/engine/systems/HostBlock.ts';

import type { Look, Unusable } from '../../../packages/engine/systems/HostBlock.ts';

/** What reading one file gave: how it looked just before, and its bytes or why it has none. */
export type FileRead = { look: Look; bytes: Uint8Array } | { look: Look; unusable: Unusable };

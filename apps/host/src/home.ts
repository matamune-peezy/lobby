// Where the files go that the command line names no place for.

import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/** The home folder of whoever runs this, or `undefined` for a user without one, as a service with systemd's `DynamicUser` is. */
function ownHome(): string | undefined {
  try {
    return homedir();
  } catch {
    return undefined;
  }
}

/**
 * The folder `variable` names (`XDG_DATA_HOME`, `XDG_CONFIG_HOME`), or `usual` in the user's home if it is not set or
 * is not an absolute path. `undefined` if the user has no home either: whoever cannot do without the folder says so.
 */
export function userFolder(env: Record<string, string | undefined>, variable: string, usual: string, home: () => string | undefined = ownHome): string | undefined {
  const named = env[variable];
  if (named !== undefined && isAbsolute(named)) return named;
  const at = env.HOME ?? home();
  return at === undefined ? undefined : join(at, usual);
}

// The secrets a host keeps for its block's host half: keys of other services, which the program may name
// in a request to the web but never sees. Each is bound to one site, and is put in a request to that site
// alone (`./fetcher.ts`).
//
// The file is JSON, an object of each secret's name and what it is:
//
//   { "OPENAI_KEY": { "site": "api.openai.com", "value": "..." } }
//
// A name is a capital letter and then at most 63 capital letters, digits and underscores. A site is a
// host name in lower case, as a URL writes it, and not an address. A value is text a header can carry:
// not empty, and with no line break, NUL or other control character but the tab. A file that cannot be
// read, is not JSON or breaks one of these rules stops the start of the host, and what says so names the
// secret but never holds a value.

import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { isIP } from 'node:net';

import { windowsAccess } from '../../../packages/engine/sandbox/hostside/windows.ts';
import { Refusal, codeOf } from './errors.ts';

/** A secret's name: what a program writes as `{{NAME}}`. */
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

/** A host name in lower case, as a URL writes it: labels of letters, digits and hyphens, joined by dots. */
const SITE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** What a value may not hold: control characters, except the tab. */
const NOT_PRINTABLE = /[\u0000-\u0008\u000a-\u001f\u007f]/;

/** One secret: the one site it is for, and its value. */
export interface Secret {
  readonly site: string;
  readonly value: string;
}

/** The secrets of a host, by name. */
export type Secrets = ReadonlyMap<string, Secret>;

/** A name as a refusal quotes it: escaped, and cut, in case what was written as a name is something else. */
function quoted(name: string): string {
  return JSON.stringify(name.length > 64 ? `${name.slice(0, 64)}...` : name);
}

/**
 * The secrets the JSON text `text` holds. It throws a `Refusal` with status 2 that begins with `where`
 * for text that is not JSON or breaks a rule; the refusal names the secret, never its value.
 */
export function parseSecrets(text: string, where: string): Secrets {
  const refused = (why: string): Refusal => new Refusal(`${where} ${why}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // What JSON.parse says quotes the text, which may be a value: it is not repeated.
    throw refused('is not JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw refused('must be one JSON object of secrets, { "NAME": { "site": "...", "value": "..." } }');
  }
  const secrets = new Map<string, Secret>();
  for (const [name, entry] of Object.entries(parsed)) {
    if (!SECRET_NAME.test(name)) {
      throw refused(`names a secret ${quoted(name)}: a name is a capital letter and then at most 63 capital letters, digits and underscores`);
    }
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw refused(`has a secret ${name} that is not an object of its site and its value`);
    }
    const other = Object.keys(entry).find((key) => key !== 'site' && key !== 'value');
    if (other !== undefined) throw refused(`has a secret ${name} with ${quoted(other)}, which is neither site nor value`);
    const { site, value } = entry as { site?: unknown; value?: unknown };
    if (typeof site !== 'string' || !SITE.test(site) || isIP(site) !== 0) {
      throw refused(`has a secret ${name} whose site is not a host name in lower case, such as api.example.com`);
    }
    if (typeof value !== 'string' || value.length === 0 || NOT_PRINTABLE.test(value)) {
      throw refused(`has a secret ${name} whose value is not text on one line: it must not be empty, or hold a line break, a NUL or another control character`);
    }
    secrets.set(name, { site, value });
  }
  return secrets;
}

/**
 * Reads the secrets file at `path`. It throws a `Refusal` with status 2 for a file that cannot be read or
 * breaks a rule. `warn` is told if the file can be read by others than its owner, which does not stop the
 * start: it is the owner's file to keep.
 */
export function loadSecrets(path: string, warn: (line: string) => void = () => {}): Secrets {
  const where = `the secrets file ${path}`;
  let text: string;
  try {
    const fd = openSync(path, 'r');
    try {
      const mode = fstatSync(fd).mode & 0o777;
      if (process.platform === 'win32') {
        try { windowsAccess(path, 'check'); } catch { warn(`${where} may be readable by others. Check its NTFS permissions.`); }
      } else if ((mode & 0o077) !== 0) warn(`${where} can be read by others than its owner (mode ${mode.toString(8).padStart(4, '0')}): chmod 600 it`);
      text = readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    throw new Refusal(`${where} cannot be read (${codeOf(error)})`);
  }
  return parseSecrets(text, where);
}

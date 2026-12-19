// A Windows pipe has a machine-wide name. Authenticate both ends with a private
// per-folder credential. The name alone (visible in the list of pipes) grants no access.
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { connect, createServer } from 'node:tls';
import type { Socket } from 'node:net';

import { windowsAccess } from '../../../packages/engine/sandbox/hostside/windows.ts';
import { Refusal, codeOf } from './errors.ts';

export function pipeName(path: string): string {
  return '\\\\.\\pipe\\mv-host-' + createHash('sha256').update(path.toLowerCase()).digest('hex');
}

function credential(path: string, create: boolean): Buffer {
  const marker = 'mv-host control ';
  try {
    if (create && !lstatSync(path, { throwIfNoEntry: false })) {
      try {
        windowsAccess(path, 'create', marker + randomBytes(32).toString('hex'));
      } catch (error) {
        if (codeOf(error) !== 'EEXIST') throw error;
      }
    }
    const file = lstatSync(path);
    if (!file.isFile() || file.size !== marker.length + 64) throw new Error();
    windowsAccess(path, 'check');
    const text = readFileSync(path, 'utf8');
    if (!text.startsWith(marker) || !/^[0-9a-f]{64}$/.test(text.slice(marker.length))) throw new Error();
    return Buffer.from(text.slice(marker.length), 'hex');
  } catch (error) {
    if (!create && codeOf(error) === 'ENOENT') throw new Refusal(`no host runs for this folder (nothing answers at ${path})`, 3);
    throw new Refusal(`cannot use ${path} as a private control file. Check NTFS permissions and Windows PowerShell.`);
  }
}

// OpenSSL's pre-shared-key cipher suite authenticates the server without a certificate.
const options = { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', ciphers: 'PSK-AES128-GCM-SHA256' } as const;

export function pipeServer(path: string, serve: (socket: Socket) => void) {
  const psk = credential(path, true);
  return createServer({ ...options, handshakeTimeout: 5000, pskCallback: () => psk }, serve);
}

export function pipeClient(path: string) {
  const psk = credential(path, false);
  return connect({
    ...options, path: pipeName(path), pskCallback: () => ({ identity: 'mv-host', psk }),
    checkServerIdentity: () => undefined,
  });
}

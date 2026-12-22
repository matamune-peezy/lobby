// `mv-host` as it is, but for this: 127.0.0.1 is said to be a public address, the files are served at the port given
// first, and a certificate for it is there already, one the host has signed itself, so that nobody is asked for one.
//
//   node files-host.mjs <port> <folder for the certificate> run <block> ...

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { certificateFor } from '../../src/acme.ts';
import { startHost } from '../../src/host.ts';
import { main } from '../../src/main.ts';
import { newKey } from './authority.mjs';

const [port, folder, ...words] = process.argv.slice(2);
const day = 24 * 60 * 60 * 1000;
const key = newKey();
mkdirSync(join(folder, '127.0.0.1'), { recursive: true });
writeFileSync(
  join(folder, '127.0.0.1', 'certificate.pem'),
  key.export({ type: 'pkcs8', format: 'pem' }) + certificateFor('127.0.0.1', key, key, Date.now() - day, Date.now() + 6 * day),
  { mode: 0o600 },
);
const files = { folder, port: Number(port), isPublic: () => true };
process.exit(await main(words, { startHost: (options) => startHost({ ...options, files: { ...options.files, ...files } }) }));

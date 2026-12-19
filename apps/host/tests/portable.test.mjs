// A host-only production install, the shipped WASM and a local test node.
// Keep all identities, stores and control files in the test's temporary directory.
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { listOf } from '../../../packages/engine/tests/list.mjs';
import { NO_NODE, startNode } from '../../../packages/engine/tests/node.mjs';
import { check, written } from '../../../packages/engine/tests/hostside.mjs';
import { BIN, run, start, tempDir, until } from './helpers.mjs';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const visitor = fileURLToPath(new URL('./fixtures/visitor.mjs', import.meta.url));
const event = async (who, name) => JSON.parse(await who.line((line) => JSON.parse(line).event === name, 30_000));

test('a missing memory monitor refuses the check before the program starts', async () => {
  const one = check(written('export function outside() {}'), { proc: join(root, 'no-such-proc') });
  assert.match((await one.outcome).unmade, /memory cannot be capped/);
  assert.equal(one.host.pid, 0);
});

test('an outside that loops is stopped by its deadline', { timeout: 20_000 }, async () => {
  const one = check(written('export function outside() { while (true) {} }'));
  const { result, unmade } = await one.outcome;
  assert.equal(result?.verdict.kind, 'clock', unmade);
});

test('standalone host serves a visitor, reloads and restarts with its identity', { skip: NO_NODE, timeout: 150_000 }, async (t) => {
  const top = await tempDir(t);
  const folder = join(top, "owner's block");
  await cp(join(root, 'dev/blocks/starter'), folder, { recursive: true });
  const env = { HOME: top, XDG_CONFIG_HOME: top, XDG_DATA_HOME: top, LOCALAPPDATA: top };
  if (process.platform === 'linux') env.XDG_RUNTIME_DIR = top;
  if (process.platform === 'win32') {
    for (const name of ['SystemRoot', 'USERPROFILE', 'TEMP', 'TMP', 'WINDIR', 'ProgramData', 'ProgramFiles']) {
      if (process.env[name]) env[name] = process.env[name];
    }
  }
  const command = async (name, ...args) => {
    const result = await run(t, BIN, [name, folder, ...args], env);
    assert.equal(result.status, 0, result.err + result.out);
    return result.out;
  };
  assert.match(await command('validate'), /outside: ok/);
  const node = await startNode(t);
  const world = join(top, 'world.json');
  await writeFile(world, listOf([node]));
  const args = ['run', folder, '--world', world, '--rtc-bind', '127.0.0.1', '--corner', '25,25', '--json'];
  const launch = () => start(t, BIN, args, env);
  const status = async () => JSON.parse(await command('status', '--json'));
  const host = launch();
  const first = await event(host, 'started');
  await event(host, 'block-live');
  const loaded = await event(host, 'scene-loaded');
  const duplicate = await run(t, BIN, args, env);
  assert.equal(duplicate.status, 2, duplicate.err);
  assert.match(duplicate.err, /already runs/);
  if (process.platform === 'win32') {
    // Knowing the pipe name alone must not let another user run a command.
    const { connect } = await import('node:tls');
    const { pipeName } = await import('../src/pipe.ts');
    const stranger = connect({
      path: pipeName(first.control), maxVersion: 'TLSv1.2', ciphers: 'PSK-AES128-GCM-SHA256',
      pskCallback: () => ({ identity: 'mv-host', psk: Buffer.alloc(32) }),
      checkServerIdentity: () => undefined,
    });
    await new Promise((resolve, reject) => {
      stranger.once('secureConnect', () => reject(new Error('a stranger authenticated')));
      stranger.once('error', resolve);
    });
    stranger.destroy();
  }
  const guest = start(t, visitor, [root, world, '28,28', '--relay-players'], env);
  assert.equal((await event(guest, 'scene')).host, first.key);
  await until(async () => (await status()).program.state === 'running', 20_000);
  const live = await status();
  assert.ok(live.block.live && live.counters.blobBytesSent > 0 && live.links.open > 0);
  assert.match(await command('logs', '--json'), /scene-loaded/);
  guest.child.kill();
  await guest.ended;

  const main = join(folder, 'main.js');
  const original = await readFile(main, 'utf8');
  await writeFile(main, "import 'node:fs';\n" + original);
  const denied = await run(t, BIN, ['reload', folder], env);
  assert.equal(denied.status, 1, denied.err);
  assert.match(denied.out, /import-unknown/);
  assert.equal((await status()).scene, loaded.manifest);

  await writeFile(main, original + '\n// a new version\n');
  await command('reload');
  const changed = await status();
  assert.notEqual(changed.scene, loaded.manifest);
  assert.deepEqual(changed.folderErrors, []);
  // A forced exit exercises stale sockets and pipe cleanup too.
  host.child.kill('SIGKILL');
  await host.ended;
  assert.equal((await run(t, BIN, ['status', folder], env)).status, 3);
  const again = launch();
  const second = await event(again, 'started');
  assert.equal(second.identity, first.identity);
  assert.equal(second.key, first.key);
  await event(again, 'block-live');
  assert.equal((await event(again, 'scene-loaded')).manifest, changed.scene);
  again.child.kill();
  await again.ended;
});

test('Windows refuses a key readable by every user', { skip: process.platform !== 'win32' }, async (t) => {
  const { execFileSync } = await import('node:child_process');
  const { loadKey } = await import('../src/key.ts');
  const dir = join(await tempDir(t), 'key folder');
  await mkdir(dir);
  const key = join(dir, 'host.key');
  await loadKey(key);
  execFileSync('icacls.exe', [key, '/grant', '*S-1-1-0:R']);
  await assert.rejects(loadKey(key), /private NTFS permissions/);
});

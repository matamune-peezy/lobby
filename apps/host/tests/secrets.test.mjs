// The file of a host's secrets: what it may hold, and that a file that breaks a rule stops the start with a
// sentence that names the secret and never says its value.

import assert from 'node:assert/strict';
import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { Refusal } from '../src/errors.ts';
import { loadSecrets, parseSecrets } from '../src/secrets.ts';
import { tempDir } from './helpers.mjs';

const VALUE = 'sk-proj-0123456789abcdef\tend';

/** Reading `text` is refused with status 2, with a message that passes `says` and holds no value. */
function refused(text, says) {
  assert.throws(() => parseSecrets(text, 'the file'), (error) => {
    assert.ok(error instanceof Refusal, String(error));
    assert.equal(error.status, 2);
    assert.match(error.message, says);
    assert.ok(!error.message.includes('sk-proj'), error.message);
    return true;
  });
}

test('a secret is a name, the one site it is for and its value', () => {
  const secrets = parseSecrets(JSON.stringify({ OPENAI_KEY: { site: 'api.openai.com', value: VALUE }, K: { value: 'é ü', site: 'a-b.example' } }), 'the file');
  assert.deepEqual([...secrets], [['OPENAI_KEY', { site: 'api.openai.com', value: VALUE }], ['K', { site: 'a-b.example', value: 'é ü' }]]);
  assert.equal(parseSecrets('{}', 'the file').size, 0);
  assert.equal(parseSecrets(JSON.stringify({ [`A${'B'.repeat(63)}`]: { site: 'x.y', value: 'v' } }), 'the file').size, 1);
});

test('a file that breaks a rule is refused by the name of the secret, never with its value', () => {
  const one = (name, entry) => JSON.stringify({ [name]: entry });
  refused(`{"KEY": {"site": "a.b", "value": "sk-proj-1"`, /^the file is not JSON$/);
  refused('{"KEY": "sk-proj-1"}', /^the file has a secret KEY that is not an object of its site and its value$/);
  for (const text of ['[]', 'null', '"sk-proj-1"', '1']) refused(text, /^the file must be one JSON object of secrets/);
  for (const name of ['key', '1KEY', 'KEY-1', '', `A${'B'.repeat(64)}`, 'KÉY']) {
    refused(one(name, { site: 'a.b', value: 'sk-proj-1' }), /^the file names a secret ".*": a name is a capital letter/);
  }
  for (const site of ['API.openai.com', 'https://api.openai.com', 'api.openai.com/', 'api.openai.com:443', '127.0.0.1', '', '-a.b', 'a..b', 'a b', 7]) {
    refused(one('KEY', { site, value: 'sk-proj-1' }), /^the file has a secret KEY whose site is not a host name in lower case/);
  }
  for (const value of ['', 'sk-proj-1\n', 'sk-proj-1\r', 'sk-proj\u0000-1', 'sk-proj\u001b-1', 'sk-proj\u007f', 12, null]) {
    refused(one('KEY', { site: 'a.b', value }), /^the file has a secret KEY whose value is not text on one line/);
  }
  refused(one('KEY', { site: 'a.b', value: 'sk-proj-1', note: 'sk-proj-2' }), /^the file has a secret KEY with "note", which is neither site nor value$/);
  refused(one('KEY', { value: 'sk-proj-1' }), /^the file has a secret KEY whose site/);
});

test('a file is read, a file others can read is warned of, and one that cannot be read is refused', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'secrets.json');
  await writeFile(path, JSON.stringify({ KEY: { site: 'a.b', value: VALUE } }), { mode: 0o600 });
  const warned = [];
  assert.equal(loadSecrets(path, (line) => warned.push(line)).get('KEY').value, VALUE);
  assert.deepEqual(warned, []);
  await chmod(path, 0o640);
  assert.equal(loadSecrets(path, (line) => warned.push(line)).size, 1);
  assert.deepEqual(warned, [`the secrets file ${path} can be read by others than its owner (mode 0640): chmod 600 it`]);
  assert.throws(() => loadSecrets(join(dir, 'none.json')), (error) => error instanceof Refusal && error.status === 2 && error.message === `the secrets file ${join(dir, 'none.json')} cannot be read (ENOENT)`);
  assert.throws(() => loadSecrets(dir), (error) => error instanceof Refusal && /cannot be read \(EISDIR\)$/.test(error.message));
  await writeFile(path, '{"KEY": {"site": "a.b", "value": "sk-proj-1\\n"}}');
  assert.throws(() => loadSecrets(path), (error) => error instanceof Refusal && error.message === `the secrets file ${path} has a secret KEY whose value is not text on one line: it must not be empty, or hold a line break, a NUL or another control character`);
});

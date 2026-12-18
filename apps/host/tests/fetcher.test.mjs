// The host's requests to the web for a block's host half: which addresses it may connect to, and, over a
// server of HTTPS of the test's own on 127.0.0.1, how it follows redirects, where it stops reading, how it
// gives up, which URLs it refuses, and how it puts the host's secrets in and takes them out again.
//
// Nothing here leaves the machine. The server's certificate is made for the run with the command openssl,
// in a folder that is removed after it, for the names site.test and other.test, which the fetcher is told
// are at 127.0.0.1, and which it is let connect to (`resolve`, `allow`, `ca`): everything else is the real
// fetcher. The tests of the address rule itself use the rule as it is.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';

import { USER_AGENT, WIRE_NUMBERS, createFetcher, isPublicAddress } from '../src/fetcher.ts';
import { parseSecrets } from '../src/secrets.ts';
import { tempDir } from './helpers.mjs';

const { MAX_FETCHED_BYTES, MAX_FETCH_HEADERS, MAX_FETCH_HEADER_BYTES, MAX_REDIRECTS } = WIRE_NUMBERS;
const VALUE = 'sk-test 0123456789+/=abc';
const OTHER_VALUE = 'other-secret-value-xyz';
const SECRETS = parseSecrets(
  JSON.stringify({ SITE_KEY: { site: 'site.test', value: VALUE }, OTHER_KEY: { site: 'other.test', value: OTHER_VALUE } }),
  'the test',
);
const VALUES = [VALUE, OTHER_VALUE, encodeURIComponent(VALUE)];
/** Every error an answer of these tests gave, which is held to have no value of a secret in it at the end. */
const errors = [];

let server;
let port;
let ca;
/** Every request the server was asked, with its host, method, URL, headers and body. */
const asked = [];
/** For the bomb: how many of its members the server wrote, and whether it was through all of them. */
const bomb = { written: 0, finished: false, member: undefined, members: 1024 };

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

before(async () => {
  const dir = await tempDir({ after });
  const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', key, '-out', cert, '-days', '1',
    '-subj', '/CN=site.test', '-addext', 'subjectAltName=DNS:site.test,DNS:other.test,IP:127.0.0.1',
  ], { stdio: 'ignore' });
  ca = readFileSync(cert, 'utf8');
  // Sixteen MiB of zeros, which gzip makes about 16 KiB of. The server sends 1024 of them, 16 GiB inflated.
  bomb.member = gzipSync(Buffer.alloc(16 * 1024 * 1024), { level: 9 });
  server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    const host = request.headers.host.split(':')[0];
    const url = new URL(request.url, `https://${request.headers.host}`);
    asked.push({ host, method: request.method, url: request.url, headers: request.headers, body });
    const there = (path, to = 'site.test', scheme = 'https') => `${scheme}://${to}:${port}${path}`;
    const [, route, rest] = /^\/([^/]*)\/?(.*)$/.exec(url.pathname);
    switch (route) {
      case 'echo':
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ host, method: request.method, url: request.url, headers: request.headers, body }));
        return;
      case 'hops': {
        // /hops/N redirects N times before it answers.
        const left = Number(rest);
        if (left === 0) return response.end('arrived');
        response.writeHead(302, { location: `/hops/${left - 1}` });
        return response.end();
      }
      case 'status':
        // /status/303 redirects with that status to /echo.
        response.writeHead(Number(rest), { location: '/echo' });
        return response.end();
      case 'away':
        response.writeHead(302, { location: there('/echo', 'other.test') });
        return response.end('away to other.test');
      case 'plain':
        response.writeHead(302, { location: there('/echo', 'site.test', 'http') });
        return response.end();
      case 'size': {
        // /size/N answers N bytes, with its length said or, after /size/N/chunked, without.
        const [count, how] = rest.split('/');
        if (how !== 'chunked') response.setHeader('content-length', count);
        const block = Buffer.alloc(65536, 0x61);
        for (let left = Number(count); left > 0; left -= block.length) {
          if (!response.write(block.subarray(0, Math.min(left, block.length)))) await new Promise((done) => response.once('drain', done));
          if (response.destroyed) return;
        }
        return response.end();
      }
      case 'encoded': {
        const text = Buffer.from(`inflated ${rest} with ${url.searchParams.get('say') ?? ''}`);
        const coded = { gzip: gzipSync, deflate: deflateSync, br: brotliCompressSync }[rest](text);
        response.writeHead(200, { 'content-encoding': rest });
        return response.end(coded);
      }
      case 'bomb': {
        bomb.written = 0;
        bomb.finished = false;
        response.writeHead(200, { 'content-encoding': 'gzip' });
        for (let i = 0; i < bomb.members; i += 1) {
          // After the first member the server waits: one member alone is 16 times the limit, inflated.
          if (i === 1) await new Promise((done) => setTimeout(done, 3000));
          if (response.destroyed || response.socket?.destroyed) return;
          bomb.written += 1;
          if (!response.write(bomb.member)) {
            await new Promise((done) => {
              const on = () => {
                response.off('drain', on);
                response.off('close', on);
                done();
              };
              response.on('drain', on);
              response.on('close', on);
            });
          }
        }
        bomb.finished = true;
        return response.end();
      }
      case 'never':
        // Answers nothing, until the test is over.
        return;
      case 'reflect':
        // Says the value of the header x-key back: in a header, in the body, and in a redirect to this site.
        if (rest === 'redirect') {
          response.writeHead(302, { location: `/reflect?again=${encodeURIComponent(request.headers['x-key'] ?? '')}` });
          return response.end();
        }
        response.writeHead(200, { 'x-said': request.headers['x-key'] ?? '', 'content-encoding': 'gzip' });
        return response.end(gzipSync(`you said ${request.headers['x-key']} and ${url.searchParams.get('again')}`));
      case 'headers': {
        // Many headers, a cookie, a long one and names in capitals.
        const raw = ['Set-Cookie', 'a=1', 'X-First', 'one', 'Set-Cookie2', 'b=2'];
        raw.push('X-Long', 'v'.repeat(MAX_FETCH_HEADER_BYTES));
        for (let i = 0; i < 100; i += 1) raw.push(`X-Many-${i}`, String(i));
        response.writeHead(200, raw);
        return response.end('headers');
      }
      default:
        response.writeHead(404);
        return response.end('no such thing');
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  port = server.address().port;
});

after(() => {
  server.closeAllConnections();
  server.close();
  for (const error of errors) {
    for (const value of VALUES) assert.ok(!error.includes(value), `an error held a secret's value: ${error}`);
  }
});

/** A fetcher that finds site.test and other.test at 127.0.0.1, and may connect there. */
const local = (more = {}) =>
  createFetcher({
    resolve: async (host) => (host === 'site.test' || host === 'other.test' ? [{ address: '127.0.0.1', family: 4 }] : []),
    allow: (address) => address === '127.0.0.1',
    ca,
    ...more,
  });
const url = (path, host = 'site.test') => `https://${host}:${port}${path}`;
const GET = (path, more = {}) => ({ url: url(path), method: 'GET', headers: [], body: null, ...more });

/** Asks `request` of `fetcher`, and keeps an error it answers. */
async function ask(fetcher, request, signal = new AbortController().signal) {
  const answer = await fetcher(request, signal);
  if ('error' in answer) errors.push(answer.error);
  return answer;
}
const text = (answer) => Buffer.from(answer.body).toString('utf8');
const json = (answer) => JSON.parse(text(answer));
const failed = (answer, says) => {
  assert.ok('error' in answer, `there was an answer: ${answer.status}`);
  assert.match(answer.error, says);
};

test('the address rule: only addresses the internet leads to are public, and an address of IPv6 that holds one of IPv4 is held to that one', () => {
  const table = {
    // IPv4
    '8.8.8.8': true, '1.1.1.1': true, '93.184.216.34': true, '11.0.0.1': true, '172.32.0.1': true, '100.128.0.1': true, '198.20.0.1': true,
    '0.0.0.0': false, '0.1.2.3': false, '10.1.2.3': false, '100.64.0.1': false, '100.127.255.255': false, '127.0.0.1': false, '127.255.0.9': false,
    '169.254.169.254': false, '172.16.0.1': false, '172.31.255.255': false, '192.0.0.8': false, '192.0.2.1': false, '192.88.99.1': false,
    '192.168.1.1': false, '198.18.0.1': false, '198.19.255.1': false, '198.51.100.1': false, '203.0.113.1': false, '224.0.0.1': false,
    '239.255.255.250': false, '240.0.0.1': false, '255.255.255.255': false,
    // IPv6
    '2606:4700:4700::1111': true, '2001:4860:4860::8888': true, '2a00:1450:4001:800::200e': true,
    '::': false, '::1': false, 'fc00::1': false, 'fd12:3456::1': false, 'fe80::1': false, 'fec0::1': false, 'ff02::1': false,
    '2001:db8::1': false, '2001:db8:ffff::1': false, '100::1': false, '3fff::1': false, '2001:2::1': false, '2001:10::1': false, '4000::1': false,
    // An address of IPv4 mapped, in both its ways of writing.
    '::ffff:8.8.8.8': true, '::ffff:808:808': true, '::ffff:127.0.0.1': false, '::ffff:7f00:1': false, '::ffff:10.0.0.1': false, '::ffff:192.168.0.1': false,
    // An address of IPv4 the old way, which no route leads to.
    '::8.8.8.8': false, '::127.0.0.1': false,
    // NAT64, and the range of NAT64 for a network of its own.
    '64:ff9b::8.8.8.8': true, '64:ff9b::808:808': true, '64:ff9b::a00:1': false, '64:ff9b::127.0.0.1': false, '64:ff9b:1::808:808': false,
    // 6to4.
    '2002:808:808::1': true, '2002:0a00:0001::1': false, '2002:7f00:1::': false, '2002:c0a8:101::1': false,
    // Teredo: the server, and the client with every bit flipped (1.1.1.1 is fefe:fefe, 127.0.0.1 is 80ff:fffe).
    '2001:0:808:808::fefe:fefe': true, '2001:0:a00:1::fefe:fefe': false, '2001:0:808:808::80ff:fffe': false, '2001:0:4136:e378:8000:63bf:3fff:fdd2': false,
    // What is no address.
    'fe80::1%eth0': false, 'site.test': false, '': false, '1.2.3': false, '::ffff:1.2.3.256': false,
  };
  for (const [address, expected] of Object.entries(table)) assert.equal(isPublicAddress(address), expected, address);
});

test('a name or a literal that leads to an address that is not public is not asked', async () => {
  // The real rule: site.test is said to be at private addresses.
  for (const addresses of [[{ address: '10.0.0.5', family: 4 }], [{ address: '127.0.0.1', family: 4 }, { address: '::1', family: 6 }], [{ address: '::ffff:192.168.1.2', family: 6 }]]) {
    const fetcher = createFetcher({ resolve: async () => addresses, ca });
    failed(await ask(fetcher, GET('/echo')), /^site\.test is not on the public internet, and only a public address may be asked$/);
  }
  const before = asked.length;
  // An address in the URL is held to the same rule, however it is written, and nothing is looked up.
  const lookups = [];
  const fetcher = createFetcher({ resolve: async (host) => (lookups.push(host), []), ca });
  for (const host of ['127.0.0.1', '[::1]', '[::ffff:127.0.0.1]', '0x7f.1', '2130706433', '[64:ff9b::7f00:1]', '[2002:7f00:1::]', '10.1.1.1', '[fe80::1]']) {
    failed(await ask(fetcher, { ...GET('/echo'), url: url('/echo', host) }), /is not on the public internet/);
  }
  assert.deepEqual(lookups, []);
  assert.equal(asked.length, before, 'the server was asked');
  // A name that is nowhere.
  failed(await ask(fetcher, GET('/echo')), /^site\.test could not be found$/);
  // With some of a name's addresses allowed, only those are connected to: 10.9.9.9 would never answer.
  const some = local({ resolve: async () => [{ address: '10.9.9.9', family: 4 }, { address: '127.0.0.1', family: 4 }], timeoutMs: 5000 });
  assert.equal((await ask(some, GET('/echo'))).status, 200);
});

test('a request is sent as it was made, with the host\'s own accept-encoding and user-agent', async () => {
  const answer = await ask(local(), {
    url: url('/echo?a=1'), method: 'POST', headers: [['x-one', 'a'], ['content-type', 'text/plain'], ['x-one', 'b']], body: new TextEncoder().encode('hello'),
  });
  assert.equal(answer.status, 200);
  assert.equal(answer.url, url('/echo?a=1'));
  const seen = json(answer);
  assert.deepEqual([seen.host, seen.method, seen.url, seen.body], ['site.test', 'POST', '/echo?a=1', 'hello']);
  assert.equal(seen.headers['x-one'], 'a, b');
  assert.equal(seen.headers['user-agent'], USER_AGENT);
  assert.equal(seen.headers['accept-encoding'], 'gzip, deflate, br');
  assert.equal(seen.headers['content-length'], '5');
  assert.equal(seen.headers.cookie, undefined);
  assert.ok(answer.headers.some(([name, value]) => name === 'content-type' && value === 'application/json'));
  // A HEAD has no body, and an answer with no content neither.
  const head = await ask(local(), GET('/echo', { method: 'HEAD' }));
  assert.deepEqual([head.status, head.body.length], [200, 0]);
});

test('the answer\'s headers are in lower case, without cookies, and only as many as fit', async () => {
  const answer = await ask(local(), GET('/headers'));
  assert.equal(answer.status, 200);
  const names = answer.headers.map(([name]) => name);
  assert.ok(names.every((name) => name === name.toLowerCase()));
  assert.ok(!names.includes('set-cookie') && !names.includes('set-cookie2'));
  assert.ok(names.includes('x-first'));
  assert.ok(answer.headers.length <= MAX_FETCH_HEADERS);
  const bytes = answer.headers.reduce((sum, [name, value]) => sum + Buffer.byteLength(name) + Buffer.byteLength(value), 0);
  assert.ok(bytes <= MAX_FETCH_HEADER_BYTES, `${bytes} bytes of headers`);
  // The long one did not fit, and nothing after it is kept, so that the order is never broken.
  assert.ok(!names.includes('x-long') && !names.includes('x-many-0'));
});

test('redirects are followed at most MAX_REDIRECTS times, each to https, and change the method as a browser does', async () => {
  const fetcher = local();
  const five = await ask(fetcher, GET(`/hops/${MAX_REDIRECTS}`));
  assert.deepEqual([five.status, text(five), five.url], [200, 'arrived', url('/hops/0')]);
  failed(await ask(fetcher, GET(`/hops/${MAX_REDIRECTS + 1}`)), /^the request was redirected more than 5 times$/);
  failed(await ask(fetcher, GET('/plain')), /^the request was redirected to a URL that is http, and only https may be asked$/);

  const post = (status, method = 'POST') =>
    ask(fetcher, { url: url(`/status/${status}`), method, headers: [['content-type', 'text/plain'], ['x-kept', 'yes']], body: new TextEncoder().encode('the body') });
  for (const [status, method, after, body] of [
    [303, 'POST', 'GET', ''], [303, 'PUT', 'GET', ''], [301, 'POST', 'GET', ''], [302, 'POST', 'GET', ''],
    [302, 'PUT', 'PUT', 'the body'], [307, 'POST', 'POST', 'the body'], [308, 'PUT', 'PUT', 'the body'], [308, 'DELETE', 'DELETE', 'the body'],
  ]) {
    const seen = json(await post(status, method));
    assert.deepEqual([seen.method, seen.body], [after, body], `${status} after ${method}`);
    assert.equal(seen.headers['content-type'], after === 'GET' ? undefined : 'text/plain');
    assert.equal(seen.headers['x-kept'], 'yes');
  }
  // To another site, the program's word on who it is stays behind.
  const away = await ask(fetcher, GET('/away', { headers: [['authorization', 'Basic abc'], ['x-kept', 'yes']] }));
  const seen = json(away);
  assert.deepEqual([seen.host, seen.headers.authorization, seen.headers['x-kept'], away.url], ['other.test', undefined, 'yes', url('/echo', 'other.test')]);
});

test('an answer is inflated, and more than MAX_FETCHED_BYTES of it, before or after inflating, is an error', async () => {
  const fetcher = local();
  for (const coding of ['gzip', 'deflate', 'br']) {
    assert.equal(text(await ask(fetcher, GET(`/encoded/${coding}`))), `inflated ${coding} with `);
  }
  assert.equal((await ask(fetcher, GET(`/size/${MAX_FETCHED_BYTES}`))).body.length, MAX_FETCHED_BYTES);
  assert.equal((await ask(fetcher, GET(`/size/${MAX_FETCHED_BYTES}/chunked`))).body.length, MAX_FETCHED_BYTES);
  const tooMuch = /^the answer is more than 1048576 bytes, which is the most a program may be given$/;
  failed(await ask(fetcher, GET(`/size/${MAX_FETCHED_BYTES + 1}`)), tooMuch);
  failed(await ask(fetcher, GET(`/size/${8 * MAX_FETCHED_BYTES}/chunked`)), tooMuch);
});

test('a compressed bomb is stopped as soon as it inflates past the limit, not after', async () => {
  const began = Date.now();
  failed(await ask(local(), GET('/bomb')), /^the answer is more than 1048576 bytes/);
  const ms = Date.now() - began;
  // The fetcher stopped inside the first member, before the server sent a second: it neither waited for
  // the end of the body nor for more than the limit of it to come in.
  assert.ok(ms < 2000, `it took ${ms} ms`);
  await sleep(100);
  assert.equal(bomb.finished, false, 'the server sent the whole bomb');
  assert.equal(bomb.written, 1, `${bomb.written} members were written`);
});

test('a request is given up after its time, or once its signal is aborted', async () => {
  const slow = local({ timeoutMs: 300 });
  const began = Date.now();
  failed(await ask(slow, GET('/never')), /^no answer came within 0\.3 s$/);
  assert.ok(Date.now() - began < 3000);
  // Also while the body comes: the bomb's server waits for the reader.
  const fetcher = local();
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 200);
  failed(await ask(fetcher, GET('/never'), controller.signal), /^the request was called off$/);
  const early = new AbortController();
  early.abort();
  const before = asked.length;
  failed(await ask(fetcher, GET('/echo'), early.signal), /^the request was called off$/);
  assert.equal(asked.length, before, 'a request that was called off before it began was sent');
});

test('only https is asked, and a URL with a user is not', async () => {
  const fetcher = local();
  for (const [address, scheme] of [
    [`http://site.test:${port}/echo`, 'http'], ['file:///etc/passwd', 'file'], ['data:text/plain,hi', 'data'], ['ftp://site.test/', 'ftp'],
    ['ws://site.test/', 'ws'], ['wss://site.test/', 'wss'], ['javascript:alert(1)', 'javascript'],
  ]) {
    failed(await ask(fetcher, GET('/', { url: address })), new RegExp(`^only https may be asked, and this URL is ${scheme}$`));
  }
  failed(await ask(fetcher, GET('/', { url: 'not a url' })), /^the URL cannot be read$/);
  failed(await ask(fetcher, GET('/', { url: `https://me:pw@site.test:${port}/echo` })), /^a URL may not name a user or a password$/);
  failed(await ask(fetcher, GET('/echo', { headers: [['host', 'other.test']] })), /^the header host may not be set$/);
  failed(await ask(fetcher, GET('/echo', { method: 'TRACE' })), /^the method TRACE may not be used$/);
});

test('a secret is put where the request names it, for its own site alone, and taken out of the answer', async () => {
  const fetcher = local({ secrets: SECRETS });
  const before = asked.length;
  const answer = await ask(fetcher, {
    url: url('/echo?key={{SITE_KEY}}&unknown={{NOPE}}'),
    method: 'POST',
    headers: [['authorization', 'Bearer {{SITE_KEY}}'], ['x-other', '{{NOPE}} {{site_key}}']],
    body: new TextEncoder().encode('{"key":"{{SITE_KEY}}","é":"é"}'),
  });
  assert.equal(answer.status, 200);
  // The server was sent the value in each place; a name that is no secret's, or not in capitals, stays as it is.
  const sent = asked.at(-1);
  assert.equal(asked.length, before + 1);
  assert.equal(sent.headers.authorization, `Bearer ${VALUE}`);
  assert.equal(sent.headers['x-other'], '{{NOPE}} {{site_key}}');
  assert.equal(sent.body, `{"key":"${VALUE}","é":"é"}`);
  assert.equal(new URL(sent.url, 'https://x').searchParams.get('key'), VALUE);
  assert.equal(new URL(sent.url, 'https://x').searchParams.get('unknown'), '{{NOPE}}');
  // The answer said it all back, and the program is given the name in its place, in the body and the URL.
  const said = text(answer);
  assert.ok(!said.includes(VALUE) && !said.includes(encodeURIComponent(VALUE)), said);
  assert.ok(said.includes('Bearer {{SITE_KEY}}'), said);
  assert.ok(!answer.url.includes('sk-test'), answer.url);
  assert.ok(answer.url.includes('{{SITE_KEY}}'), answer.url);

  // The server says the value back in a header, in a redirect to itself, and in a gzipped body.
  const reflected = await ask(fetcher, GET('/reflect/redirect', { headers: [['x-key', '{{SITE_KEY}}']] }));
  assert.equal(reflected.status, 200);
  assert.ok(reflected.headers.some(([name, value]) => name === 'x-said' && value === '{{SITE_KEY}}'), JSON.stringify(reflected.headers));
  assert.equal(text(reflected), 'you said {{SITE_KEY}} and {{SITE_KEY}}');
  assert.equal(reflected.url, url('/reflect?again={{SITE_KEY}}'));
  // Every secret is taken out, not only the one that was put in.
  const told = await ask(fetcher, GET(`/encoded/gzip?say=${encodeURIComponent(OTHER_VALUE)}`));
  assert.equal(text(told), 'inflated gzip with {{OTHER_KEY}}');
});

test('a request that names a secret of another site is not sent, and one that carries a secret does not follow it away', async () => {
  const fetcher = local({ secrets: SECRETS });
  const before = asked.length;
  for (const request of [
    GET('/echo', { headers: [['authorization', 'Bearer {{OTHER_KEY}}']] }),
    GET('/echo?k={{OTHER_KEY}}'.replace('/echo', '/echo')),
    { url: url('/echo'), method: 'POST', headers: [], body: new TextEncoder().encode('{{OTHER_KEY}}') },
    // Also when the request names its own site's secret beside it.
    GET('/echo', { headers: [['x-a', '{{SITE_KEY}}'], ['x-b', '{{OTHER_KEY}}']] }),
  ]) {
    failed(await ask(fetcher, request), /^the secret OTHER_KEY is for other\.test, and this request is to site\.test: nothing was sent$/);
  }
  assert.equal(asked.length, before, 'a request was sent');

  // A redirect away from the secret's site is the answer, for the program to follow itself.
  const away = await ask(fetcher, GET('/away', { headers: [['authorization', 'Bearer {{SITE_KEY}}']] }));
  assert.equal(away.status, 302);
  assert.equal(text(away), 'away to other.test');
  assert.ok(away.headers.some(([name, value]) => name === 'location' && value === url('/echo', 'other.test')));
  assert.equal(asked.length, before + 1, 'other.test was asked');
  // Without a secret in it, it is followed.
  assert.equal(json(await ask(fetcher, GET('/away'))).host, 'other.test');
  // A redirect within the secret's site is followed with it.
  const hops = await ask(fetcher, GET('/hops/2', { headers: [['authorization', 'Bearer {{SITE_KEY}}']] }));
  assert.equal(text(hops), 'arrived');
  assert.equal(asked.at(-1).headers.authorization, `Bearer ${VALUE}`);
});

test('no error says a secret\'s value, whatever goes wrong', async () => {
  const fetcher = local({ secrets: SECRETS, timeoutMs: 200 });
  const withSecret = (path) => GET(`${path}?k={{SITE_KEY}}`, { headers: [['authorization', '{{SITE_KEY}}']] });
  failed(await ask(fetcher, withSecret('/never')), /^no answer came within/);
  failed(await ask(fetcher, withSecret(`/hops/${MAX_REDIRECTS + 1}`)), /redirected more than/);
  failed(await ask(fetcher, withSecret('/plain')), /redirected to a URL that is http/);
  // A value with a line break is never a secret's, but a header with one is refused by the connection: by name.
  failed(await ask(fetcher, GET('/echo', { headers: [['x-bad', `{{SITE_KEY}}\n`]] })), /^the request to site\.test:\d+ failed: /);
  for (const error of errors) {
    for (const value of VALUES) assert.ok(!error.includes(value), error);
  }
});

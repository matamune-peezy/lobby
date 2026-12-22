// An authority for certificates that is this process: it speaks ACME over plain HTTP on the loopback, checks what it is sent
// as a real one does (the signature of each request, its number, the proof at the port), and signs with a key of its own.
//
// What a request for a certificate and a proof look like in DER was tried against Pebble, the test server of Let's
// Encrypt, which reads both with the code of the real one; this looks only for what the host's own code could get wrong later.

import { createHash, createPublicKey, generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import { createServer } from 'node:http';
import { connect } from 'node:tls';

import { certificateFor } from '../../src/acme.ts';

const HOUR = 60 * 60 * 1000;
export const newKey = () => generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;

/** What is in one value of DER, and what comes after it. */
function read(bytes) {
  let [length, at] = [bytes[1], 2];
  if (length & 0x80) for (length = 0, at = 2; at < 2 + (bytes[1] & 0x7f); at += 1) length = length * 256 + bytes[at];
  return { whole: bytes.subarray(0, at + length), body: bytes.subarray(at, at + length), rest: bytes.subarray(at + length) };
}

/** The key and the extensions of a request for a certificate, whose signature holds. */
function readRequest(der) {
  const { whole, rest } = read(read(der).body);
  const { rest: afterVersion } = read(read(whole).body);
  const { rest: afterName } = read(afterVersion);
  const { whole: spki, rest: extensions } = read(afterName);
  const key = createPublicKey({ key: spki, format: 'der', type: 'spki' });
  // The signature is a string of bits, whose first byte says how many are left over.
  if (!verify('sha256', whole, key, read(read(rest).rest).body.subarray(1))) throw new Error('the request is not signed by its key');
  return { key, extensions };
}

/**
 * Starts an authority that proves `address` at `port`. `asked` holds the orders it took, and `answers` what it does with
 * the next ones: `refuse` a problem to give in place of the certificate, `lifeMs` how long one lasts.
 */
export async function authority(t, { address = '127.0.0.1', port }) {
  const signer = newKey();
  const asked = [];
  const answers = { refuse: undefined, lifeMs: 160 * HOUR };
  const numbers = new Set();
  const accounts = new Map();
  let stale = 0;
  let base;
  let state = { order: 'pending', proof: 'pending' };

  /** Connects to the port as the authority does and holds what it is shown to `authorization`. */
  const prove = (authorization) =>
    new Promise((done, failed) => {
      const socket = connect({ host: address, port, servername: `${address.split('.').reverse().join('.')}.in-addr.arpa`, ALPNProtocols: ['acme-tls/1'], rejectUnauthorized: false }, () => {
        const { raw, subjectaltname } = socket.getPeerCertificate();
        const digest = createHash('sha256').update(authorization).digest();
        // The mark's name, that it is critical, and the digest in it.
        const mark = Buffer.concat([Buffer.from('06082b0601050507011f0101ff04220420', 'hex'), digest]);
        const good = socket.alpnProtocol === 'acme-tls/1' && subjectaltname === `IP Address:${address}` && raw.includes(mark);
        socket.destroy();
        if (good) done();
        else failed(new Error('what is shown is not the proof'));
      });
      socket.on('error', failed);
    });

  const server = createServer(async (request, response) => {
    const number = randomBytes(8).toString('hex');
    numbers.add(number);
    const say = (status, body, headers = {}) => {
      response.writeHead(status, { 'replay-nonce': number, 'content-type': 'application/json', ...headers });
      response.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    const problem = (status, kind, detail) => say(status, { type: `urn:ietf:params:acme:error:${kind}`, detail });
    if (request.url === '/dir') return say(200, { newNonce: `${base}/nonce`, newAccount: `${base}/account`, newOrder: `${base}/order` });
    if (request.url === '/nonce') return say(200, '');
    try {
      const parts = [];
      for await (const part of request) parts.push(part);
      const { protected: head, payload, signature } = JSON.parse(Buffer.concat(parts));
      const { alg, nonce, url, jwk, kid } = JSON.parse(Buffer.from(head, 'base64url'));
      const known = jwk ?? accounts.get(kid);
      const key = createPublicKey({ key: known, format: 'jwk' });
      const signed = verify('sha256', Buffer.from(`${head}.${payload}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));
      if (!signed || alg !== 'ES256' || url !== base + request.url || request.headers['content-type'] !== 'application/jose+json') return problem(400, 'malformed', 'not signed as it should be');
      // Every third number is said to be stale, as happens.
      if (!numbers.delete(nonce) || (stale += 1) % 3 === 0) return problem(400, 'badNonce', 'a number that is not one of mine');
      const said = payload === '' ? undefined : JSON.parse(Buffer.from(payload, 'base64url'));
      const { crv, kty, x, y } = known;
      const thumb = createHash('sha256').update(JSON.stringify({ crv, kty, x, y })).digest('base64url');
      const order = () => ({ status: state.order, authorizations: [`${base}/authorization`], finalize: `${base}/finalize`, certificate: `${base}/certificate` });
      switch (request.url) {
        case '/account':
          if (said.termsOfServiceAgreed !== true) return problem(403, 'userActionRequired', 'the terms');
          accounts.set(`${base}/account/${thumb}`, known);
          return say(201, {}, { location: `${base}/account/${thumb}` });
        case '/order':
          asked.push({ account: thumb, ...said });
          if (answers.refuse) return problem(429, answers.refuse.kind, answers.refuse.detail);
          state = { order: 'pending', proof: 'pending', token: randomBytes(16).toString('base64url') };
          return say(201, order(), { location: `${base}/order/1` });
        case '/authorization':
          return say(200, { status: state.proof, challenges: [{ type: 'http-01', url: `${base}/other`, token: 'x' }, { type: 'tls-alpn-01', url: `${base}/challenge`, token: state.token, ...(state.error ? { error: state.error } : {}) }] }, { 'retry-after': '0' });
        case '/challenge':
          prove(`${state.token}.${thumb}`).then(
            () => (state.proof = 'valid', state.order = 'ready'),
            (error) => (state.error = { type: 'urn:ietf:params:acme:error:connection', detail: error.message }, state.proof = 'invalid'),
          );
          return say(200, {});
        case '/finalize': {
          if (state.order !== 'ready') return problem(403, 'orderNotReady', 'not proven');
          const { key: held, extensions } = readRequest(Buffer.from(said.csr, 'base64url'));
          if (!extensions.includes(Buffer.from([0x87, 4, ...address.split('.').map(Number)]))) return problem(400, 'badCSR', 'it is for another address');
          state.certificate = certificateFor(address, held, signer, Date.now() - HOUR, Date.now() + answers.lifeMs);
          state.order = 'valid';
          return say(200, { ...order(), status: 'processing' });
        }
        case '/order/1':
          return say(200, order(), { 'retry-after': '0' });
        case '/certificate':
          return say(200, state.certificate);
        default:
          return problem(404, 'malformed', 'nothing is there');
      }
    } catch (error) {
      problem(500, 'serverInternal', error.message);
    }
  });
  await new Promise((listening) => server.listen(0, '127.0.0.1', listening));
  base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return { directory: `${base}/dir`, asked, answers };
}

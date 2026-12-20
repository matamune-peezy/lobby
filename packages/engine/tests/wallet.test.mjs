import './resolve-ts.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const { APP_TABLES, LIMITS, TICK } = await import('../sandbox/wire.ts');
const { runGate } = await import('../sandbox/checks.ts');
const ops = await import('../sandbox/ops.ts');
const source = readFileSync(new URL('../sandbox/inside/app.js', import.meta.url), 'utf8');
const address = '0x' + 'ab'.repeat(20);
const request = { t: 'wallet', id: 1, op: 'connect', chainId: 0, to: '', data: '0x', value: '0x0' };
const reply = { t: 'walletResult', id: 1, result: address, error: '', address, chainId: 1 };

function copy(role) {
  const context = {};
  runInNewContext(source, context);
  const sent = [];
  const { mv, runtime } = context.__mv_app({
    role, wire: APP_TABLES, limits: LIMITS, size: [10, 4, 10], things: { forget() {} },
    send: (message) => sent.push(message), now: () => 0, later() {}, log() {}, fail(e) { throw e; },
  });
  return { ...mv, ...runtime, sent };
}

test('a host cannot reach a wallet, even for a read', async () => {
  const host = copy('host');
  await assert.rejects(host.wallet.connect(), /visitor/);
  await assert.rejects(host.evm.read({ chainId: 1, to: address }), /visitor/);
  assert.deepEqual(host.sent, []);
});

test('a connection belongs to one visit and late results are ignored', async () => {
  const v = copy('visitor');
  const changes = [];
  v.wallet.on('change', () => changes.push(v.wallet.address));
  const connect = v.wallet.connect();
  assert.equal(v.wallet.connected, false);
  assert.deepEqual({ ...v.sent[0] }, request);
  v.down(reply);
  assert.equal(await connect, address);
  const reading = v.evm.read({ chainId: 1, to: address, data: '0x1234' });
  v.gone();
  await assert.rejects(reading, /Left/);
  v.down({ ...reply, id: 2 });
  assert.deepEqual(changes, [address, null]);
  assert.equal(v.wallet.chainId, null);
});

test('payments use exact integer units, including above the range of Number', async () => {
  const v = copy('visitor');
  const amount = 2n ** 117n + 1n;
  const token = '0x' + 'ef'.repeat(20);
  const payment = { chainId: 1, to: address, amount };
  const native = v.payments.pay(payment);
  const erc20 = v.payments.pay({ ...payment, token });
  assert.equal(v.sent[0].value, '0x' + amount.toString(16));
  assert.equal(v.sent[1].value, '0x0');
  assert.equal(v.sent[1].to, token);
  assert.equal(v.sent[1].data, '0xa9059cbb' + address.slice(2).padStart(64, '0') + amount.toString(16).padStart(64, '0'));
  v.down(reply);
  v.down({ ...reply, id: 2 });
  await Promise.all([native, erc20]);
  await assert.rejects(v.payments.pay({ ...payment, amount: 1n << 256n }), /Invalid/);
  await assert.rejects(v.payments.pay({ ...payment, amount: 1.5 }), /Invalid/);
});

function gate(role = 'visitor') {
  const down = [], out = [];
  const scope = { postMessage(batch) { if (batch.t === 'batch') out.push(...batch.out); } };
  const port = { postMessage(d) { if (d.t === 'walletResult') down.push(d); }, close() {} };
  runGate(scope, ops, () => 100);
  const tell = (t, more) => scope.onmessage({ data: { t, host: 'h', ...more } });
  tell('open', { opening: 1, port, start: { t: 'start', role, main: 'main.js', files: [], size: [8, 12, 6],
    limits: LIMITS, backend: 'none', immersive: false, seed: new Uint8Array(32), outside: false, init: true, name: new Uint8Array(32) } });
  return {
    tell, down, out,
    send(data) { port.onmessage({ data, ports: [] }); },
    frame() { tell('frame', { n: 0, entered: null, f: new Float32Array(TICK.LENGTH) }); },
  };
}

test('the gate refuses street requests and discards pending jobs on exit', () => {
  const g = gate();
  g.send(request);
  assert.match(g.down.pop().error, /Enter/);
  g.tell('enter');
  g.send(request);
  assert.deepEqual(g.out, [request]);
  g.send({ ...request, id: 2 });
  g.tell('leave');
  g.tell('enter');
  g.frame();
  g.tell('net', { down: reply });
  assert.deepEqual(g.out, [request]);
  assert.deepEqual(g.down, []);
});

test('arbitrary RPC methods, extra sender fields, host requests and oversize data never cross the gate', () => {
  for (const [role, extra] of [['host', {}], ['visitor', { op: 'personal_sign' }], ['visitor', { from: address }], ['visitor', { data: 'x'.repeat(32771) }]]) {
    const g = gate(role);
    g.tell('enter');
    g.send({ ...request, ...extra });
    g.frame();
    assert.deepEqual(g.out, []);
  }
});

test('balance is exact in native units and the sender is selected by the page', async () => {
  const visitor = copy('visitor');
  const reading = visitor.payments.balance(1);
  assert.deepEqual({ ...visitor.sent[0] }, { ...request, op: 'balance', chainId: 1 });
  const wei = 4700000000000000n;
  visitor.down({ ...reply, result: '0x' + wei.toString(16) });
  assert.equal(await reading, wei);
  await assert.rejects(copy('host').payments.balance(1), /visitor/);
});

test('wallet errors distinguish failed simulation from submission without exposing RPC details', async () => {
  const { walletFailure } = await import('../extras/program/WalletVisit.ts');
  for (const message of ['EVM error: OutOfFunds', 'insufficient funds for gas * price + value', 'insufficient balance']) {
    assert.match(walletFailure('simulate', new Error(message)), /Insufficient/);
  }
  const privateError = new Error('failed to reach https://example.invalid/private');
  assert.equal(walletFailure('simulate', privateError), 'Simulation failed. No transaction sent.');
  assert.match(walletFailure('send', privateError), /status unknown/);
  assert.match(walletFailure('read', privateError), /^Contract read failed/);
  assert.equal(walletFailure('send', { code: 4001 }), 'Cancelled.');
});

const { WalletVisit } = await import('../extras/program/WalletVisit.ts');
const { reviewNetwork } = await import('../ui/WalletDialog.ts');

test('review labels never guess the native token or decimals on custom chains', () => {
  assert.equal(reviewNetwork(8453, '0x1').amount, '0.000000000000000001 ETH');
  assert.equal(reviewNetwork(137, '0x0').amount, '0 POL');
  assert.equal(reviewNetwork(56, '0x8ac7230489e80000').amount, '10 BNB');
  assert.deepEqual(reviewNetwork(4294967311, '0x10'), { chain: 'Chain 4294967311', amount: '16 native base units' });
});

async function connected(overrides = {}) {
  const events = new Map(), calls = [], reviews = [], replies = [];
  const provider = {
    chain: '0x1',
    on: (key, fn) => events.set(key, fn),
    removeListener: (key) => events.delete(key),
    async request({ method, params }) {
      calls.push({ method, params });
      if (overrides[method]) return overrides[method](params);
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [address];
      if (method === 'eth_chainId') return provider.chain;
      if (method === 'wallet_switchEthereumChain') {
        provider.chain = params[0].chainId;
        events.get('chainChanged')(provider.chain);
        return null;
      }
      if (method === 'eth_call') return '0x12';
      if (method === 'eth_sendTransaction') return '0x' + '42'.repeat(32);
      if (method === 'eth_getBalance') return '0x123';
      if (method === 'eth_getTransactionReceipt') return { status: '0x1' };
      throw Error(method);
    },
  };
  const visit = new WalletVisit('owner', new AbortController().signal, result => replies.push(result), () => {}, {
    canPrompt: () => true, chooseProvider: async () => provider, review: async (_, __, ___, details) => reviews.push(details),
  });
  let serial = 0;
  async function ask(op, chainId, fields, pressed = true) {
    const id = ++serial;
    await visit.ask({ ...request, id, op, chainId, ...fields }, pressed);
    return replies.find(r => r.id === id);
  }
  assert.equal((await ask('connect', 0)).result, address);
  return { calls, reviews, events, replies, ask };
}

test('switch, balance, contract call, submission and receipt use the same arbitrary chain ID', async () => {
  const { ask, calls, reviews, events, replies } = await connected();
  const fields = { to: address, data: '0x1234', value: '0x10' };
  for (const chainId of [8453, 137, 4294967311]) {
    const hex = '0x' + chainId.toString(16);
    const count = calls.length;
    assert.match((await ask('send', chainId, fields)).error, /Switch/);
    assert.match((await ask('switch', chainId, {}, false)).error, /button/);
    assert.equal(calls.length, count);
    assert.equal((await ask('switch', chainId)).chainId, chainId);
    assert.deepEqual(calls[count], { method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] });
    events.get('chainChanged')(hex); // Some extensions notify late.
    assert.equal((await ask('balance', chainId)).result, '0x123');
    assert.equal((await ask('read', chainId, fields)).result, '0x12');
    const sent = await ask('send', chainId, fields);
    assert.deepEqual(reviews.at(-1), { ...fields, from: address, chainId });
    assert.deepEqual(calls.at(-1), { method: 'eth_sendTransaction', params: [{ ...fields, from: address, chainId: hex }] });
    assert.equal((await ask('receipt', chainId, { data: sent.result })).result, 'success');
  }
  events.get('chainChanged')('0x1');
  assert.equal(replies.at(-1).address, '');
  assert.match((await ask('read', 1, fields)).error, /Connect/);
});

test('a delayed result from the old chain cannot be used on a new one', async () => {
  const started = Promise.withResolvers(), pending = Promise.withResolvers();
  const { ask } = await connected({ eth_getBalance() { started.resolve(); return pending.promise; } });
  const balance = ask('balance', 1);
  await started.promise;
  assert.equal((await ask('switch', 8453)).chainId, 8453);
  pending.resolve('0x123');
  const stale = await balance;
  assert.equal(stale.result, '');
  assert.match(stale.error, /changed/);
});

test('a missing network never installs an RPC and a switch must keep the chosen account', async () => {
  const missing = await connected({ wallet_switchEthereumChain() { throw { code: 4902 }; } });
  assert.match((await missing.ask('switch', 31337)).error, /Add this network/);
  assert.equal(missing.calls.at(-1).method, 'wallet_switchEthereumChain');
  assert.equal((await missing.ask('balance', 1)).result, '0x123');
  const changed = await connected({ eth_accounts: () => ['0x' + 'cd'.repeat(20)] });
  assert.match((await changed.ask('switch', 137)).error, /account changed/);
  assert.match((await changed.ask('balance', 137)).error, /Connect/);
  const ignored = await connected({ wallet_switchEthereumChain: () => null });
  assert.equal((await ignored.ask('switch', 137)).address, '');
});

test('the Hyperliquid bridge separates unprivileged reads from prompts and rejects host calls', async () => {
  const host = copy('host');
  await assert.rejects(host.hyperliquid.positions(), /visitor/);
  const visitor = copy('visitor');
  const orders = visitor.hyperliquid.order({ coin: 'BTC', side: 'sell', type: 'market', size: '0.001' });
  assert.equal(visitor.sent[0].op, 'hlTrade');
  visitor.down({ ...reply, result: '{"status":"rejected"}' });
  assert.equal((await orders).status, 'rejected');
  const account = visitor.hyperliquid.account('xyz:TSLA');
  assert.equal(visitor.sent[1].op, 'hlRead');
  assert.deepEqual(JSON.parse(visitor.sent[1].data), { method: 'account', params: { coin: 'xyz:TSLA' } });
  visitor.down({ ...reply, id: 2, result: '{"active":{"coin":"xyz:TSLA"}}' });
  assert.equal((await account).active.coin, 'xyz:TSLA');
  const { ask } = await connected();
  for (const op of ['hlTrade', 'hlConnect']) assert.match((await ask(op, 0, {}, false)).error, /Press/);
  assert.match((await ask('hlRead', 0, { data: '{"method":"connect"}' }, false)).error, /Connect/);
});

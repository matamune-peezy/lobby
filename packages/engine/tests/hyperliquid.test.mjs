import './resolve-ts.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { prepare, markets } = await import('../extras/program/HyperliquidOrders.ts');
const { outcome, HyperliquidVisit } = await import('../extras/program/HyperliquidVisit.ts');
const limits = { order: 100, exposure: 500, leverage: 5 };
const meta = [{ universe: [
  { name: 'OLD', isDelisted: true }, { name: 'BTC', szDecimals: 5, maxLeverage: 40 },
] }, [{}, { markPx: '50000.0' }]];
const state = { marginSummary: { totalNtlPos: '0' }, assetPositions: [] };
const active = { coin: 'BTC', leverage: { type: 'cross', value: 2 } };
const snapshot = { list: markets(meta), active, state, otherState: state, open: [] };
const dexs = [null, { name: 'another' }, { name: 'xyz' }];
const xyzMeta = [{ collateralToken: 0, universe: [
  { name: 'xyz:OLD', isDelisted: true }, { name: 'xyz:TSLA', szDecimals: 3, maxLeverage: 20, onlyIsolated: true },
] }, [{}, { markPx: '400' }]];
const xyzActive = { coin: 'xyz:TSLA', leverage: { type: 'isolated', value: 2 } };
const xyzBuy = { coin: 'xyz:TSLA', size: '0.1' };
const buy = { coin: 'BTC', type: 'market', size: '0.00100', side: 'buy' };
const order = (changes, data = snapshot) => prepare('order', { ...buy, ...changes }, limits, data).action;
const builder = { address: '0x' + 'ab'.repeat(20), feeTenthsBps: 10 };
test('builder details are explicit, bounded and only valid on orders', () => {
  const review = prepare('order', { ...buy, builder }, limits, snapshot);
  assert.deepEqual(review.action.builder, { b: builder.address, f: 10 });
  assert.ok(review.details.includes(builder.address));
  assert.match(review.details.join(' '), /0\.01%/);
  for (const feeTenthsBps of [-1, 0, 0.1, 101, '10', null]) {
    assert.throws(() => order({ builder: { ...builder, feeTenthsBps } }));
  }
  for (const address of ['0x123', '0x' + '00'.repeat(20), builder.address + '0']) {
    assert.throws(() => order({ builder: { ...builder, address } }));
  }
  assert.throws(() => order({ builder: { ...builder, extra: true } }));
  assert.throws(() => prepare('leverage', { coin: 'BTC', leverage: 2, mode: 'cross', builder }, limits, snapshot));
});
const open = [{ coin: 'BTC', oid: 4321, limitPx: '49000', sz: '0.01', side: 'B' }];

test('perps retain asset IDs and market buys and sells use bounded IOC prices', () => {
  assert.deepEqual(order({}), { type: 'order', orders: [
    { a: 1, b: true, p: '50500', s: '0.001', r: false, t: { limit: { tif: 'Ioc' } } },
  ], grouping: 'na' });
  assert.equal(order({ side: 'sell' }).orders[0].p, '49500');
  const bracket = order({ type: 'limit', tif: 'Alo', price: '49000', tp: '51000', sl: '48000' });
  assert.equal(bracket.grouping, 'normalTpsl');
  assert.equal(bracket.orders[0].t.limit.tif, 'Alo');
  for (const leg of bracket.orders.slice(1)) assert.ok(leg.r && !leg.b && leg.t.trigger.isMarket);
  assert.equal(bracket.orders[1].t.trigger.tpsl, 'tp');
  assert.equal(bracket.orders[2].t.trigger.tpsl, 'sl');
});

test('Trade.xyz uses the exact DEX and unfiltered slot for every action and counts exposure on both venues', () => {
  const list = [...markets(meta), ...markets(xyzMeta, dexs)];
  assert.throws(() => markets(xyzMeta, [null, { name: 'wrong' }]));
  assert.throws(() => markets(xyzMeta, [...dexs, { name: 'xyz' }]));
  assert.throws(() => markets([{ ...xyzMeta[0], collateralToken: 1 }, xyzMeta[1]], dexs));
  const data = { ...snapshot, list, active: xyzActive };
  const bracket = order({ ...xyzBuy, tp: '430', sl: '390' }, data);
  assert.deepEqual(bracket.orders.map(o => o.a), [120001, 120001, 120001]);
  assert.throws(() => order({ ...xyzBuy, coin: 'TSLA' }, data));
  assert.throws(() => order(xyzBuy, { ...data, active: { ...active, coin: xyzBuy.coin } }), /isolated/);
  assert.throws(() => order(xyzBuy, { ...data, open }), /exposure/);
  assert.throws(() => order({}, { ...snapshot, otherState: { marginSummary: { totalNtlPos: '460' } } }), /exposure/);
  const change = { coin: xyzBuy.coin, leverage: 2, mode: 'isolated' };
  assert.equal(prepare('leverage', change, limits, data).action.asset, 120001);
  assert.throws(() => prepare('leverage', { ...change, mode: 'cross' }, limits, data), /isolated/);
  const working = { ...data, open: [{ ...open[0], coin: xyzBuy.coin }] };
  assert.equal(prepare('cancel', { coin: xyzBuy.coin, id: 4321 }, limits, working).action.cancels[0].a, 120001);
  const held = { ...data, state: { ...state, assetPositions: [{ position: { coin: xyzBuy.coin, szi: '0.1' } }] } };
  assert.equal(prepare('margin', { coin: xyzBuy.coin, amount: '1' }, limits, held).action.asset, 120001);
});

test('no arbitrary action, signature, network, order fields, coercion or excess precision', () => {
  for (const bad of [{ action: {} }, { type: 'withdraw' }, { nonce: 1 }, { builder: {} }, { signature: {} },
    { network: 'Testnet' }, { size: '1e-3' }, { size: 0.001 }, { size: '0.000001' }, { price: '50000' },
    { reduceOnly: 'false' }, { side: 'long' }, { type: 'limit', price: '49999.9' }, { tp: '45000' },
    { sl: '52000' }, { mode: 'isolated' }, { leverage: 3 }, { reduceOnly: true }]) assert.throws(() => order(bad));
  assert.throws(() => prepare('approveAgent', { coin: 'BTC' }, limits, snapshot));
});

test('exact order, leverage and gross limits include working orders and positions', () => {
  assert.throws(() => order({ size: '0.002' }), /Order value exceeds your \$100 limit/);
  assert.throws(() => order({}, { ...snapshot, open }), /total exposure above \$500/);
  assert.throws(() => order({}, { ...snapshot, state: { ...state, marginSummary: { totalNtlPos: '449.50000001' } } }), /exposure/);
  assert.throws(() => order({}, { ...snapshot, active: { ...active, leverage: { type: 'isolated', value: 40 } } }), /leverage/);
  const position = { coin: 'BTC', szi: '-0.001' };
  const held = { ...snapshot, open, state: { ...state, assetPositions: [{ position }] } };
  assert.equal(order({ reduceOnly: true }, held).orders[0].r, true);
  assert.throws(() => order({ reduceOnly: true, size: '0.00101' }, held));
  assert.throws(() => order({ reduceOnly: true, side: 'sell' }, held));
  const change = { coin: 'BTC', mode: 'cross', leverage: 5 };
  assert.throws(() => prepare('leverage', change, limits, held));
  assert.throws(() => prepare('leverage', { ...change, leverage: 6 }, limits, snapshot));
  assert.deepEqual(prepare('leverage', change, limits, snapshot).action, { type: 'updateLeverage', asset: 1, isCross: true, leverage: 5 });
  assert.deepEqual(prepare('cancel', { coin: 'BTC', id: 4321 }, limits, held).action, { type: 'cancel', cancels: [{ a: 1, o: 4321 }] });
  const isolated = { ...held, active: { ...active, leverage: { type: 'isolated', value: 3 } } };
  assert.equal(prepare('margin', { coin: 'BTC', amount: '1.01' }, limits, isolated).action.ntli, 1010000);
  assert.throws(() => prepare('margin', { coin: 'BTC', amount: '101' }, limits, isolated), /margin addition at \$100/);
  assert.throws(() => prepare('margin', { coin: 'BTC', amount: '-1' }, limits, isolated));
});

test('custom numeric limits above the defaults are enforced independently', () => {
  const custom = { order: 5000, exposure: 25000, leverage: 20 };
  const entry = { ...buy, size: '0.1', type: 'limit', price: '50000' };
  assert.equal(prepare('order', entry, custom, snapshot).action.orders[0].s, '0.1');
  assert.throws(() => prepare('order', { ...entry, size: '0.10001' }, custom, snapshot), /\$5000 limit/);
  assert.throws(() => prepare('order', entry, { ...custom, exposure: 500 }, snapshot), /exposure above \$500/);
  const change = { coin: 'BTC', mode: 'cross', leverage: 20 };
  assert.equal(prepare('leverage', change, custom, snapshot).action.leverage, 20);
  assert.throws(() => prepare('leverage', { ...change, leverage: 21 }, custom, snapshot), /leverage/);
});

test('unlimited removes only the selected visitor check and preserves exchange rules', () => {
  const noOrderCap = { ...limits, order: 'unlimited' };
  const noExposureCap = { ...limits, exposure: 'unlimited' };
  const noLeverageCap = { ...limits, leverage: 'unlimited' };
  const large = { ...buy, size: '0.004' };
  const busy = { ...snapshot, open };
  assert.equal(prepare('order', large, noOrderCap, snapshot).action.orders[0].s, '0.004');
  assert.throws(() => prepare('order', large, noOrderCap, busy), /total exposure/);
  assert.throws(() => prepare('order', large, noExposureCap, busy), /Order value/);
  assert.equal(prepare('order', buy, noExposureCap, busy).action.orders[0].s, '0.001');
  const change = { coin: 'BTC', mode: 'cross', leverage: 40 };
  assert.throws(() => prepare('leverage', change, noOrderCap, snapshot), /leverage/);
  assert.equal(prepare('leverage', change, noLeverageCap, snapshot).action.leverage, 40);
  assert.throws(() => prepare('leverage', { ...change, leverage: 41 }, noLeverageCap, snapshot), /leverage/);
  const high = { ...snapshot, active: { ...active, leverage: { type: 'cross', value: 40 } } };
  assert.equal(prepare('order', buy, noLeverageCap, high).action.type, 'order');
  const held = { ...snapshot, state: { ...state, assetPositions: [{ position: { coin: 'BTC', szi: '1' } }] },
    active: { ...active, leverage: { type: 'isolated', value: 3 } } };
  assert.equal(prepare('margin', { coin: 'BTC', amount: '175' }, noOrderCap, held).action.ntli, 175000000);
  assert.throws(() => prepare('margin', { coin: 'BTC', amount: '99999999999' }, noOrderCap, held), /represent exactly/);
  assert.throws(() => prepare('order', { ...buy, limits: noOrderCap }, limits, snapshot));
});

test('partial success is explicit, unknown responses and errors do not leak payloads', () => {
  const statuses = [{ filled: { oid: 8, totalSz: '0.001', avgPx: '50000' } }, { error: 'private' }, 'waitingForTrigger'];
  const answer = { status: 'ok', response: { type: 'order', data: { statuses } } };
  const result = outcome(answer, 'order', 3);
  assert.deepEqual(result.results.map(r => r.status), ['filled', 'rejected', 'waitingForTrigger']);
  assert.ok(!JSON.stringify(result).includes('private'));
  assert.throws(() => outcome(answer, 'order', 2), /unknown/);
  assert.throws(() => outcome({ status: 'err', response: 'private' }, 'cancel', 1), /rejected/);
});

test('reads cannot prompt, upgrade a grant, or outlive a visit', async () => {
  let count = 0;
  const visit = new HyperliquidVisit({ verify: async () => {} }, async () => { count++; return limits; });
  const read = JSON.stringify({ method: 'positions' });
  const connect = JSON.stringify({ method: 'connect' });
  await assert.rejects(visit.request('hlRead', read), /Connect/);
  await assert.rejects(visit.request('hlRead', connect), /Connect/);
  assert.equal(count, 0);
  assert.equal(await visit.request('hlConnect', connect), '{"trading":false}');
  await assert.rejects(visit.request('hlRead', connect));
  await assert.rejects(visit.request('hlRead', JSON.stringify({ method: 'order', params: buy })));
  await assert.rejects(visit.request('hlTrade', JSON.stringify({ method: 'order', params: buy })));
  assert.equal(count, 1);
  visit.stop();
  await assert.rejects(visit.request('hlRead', read), /abort/i);
});

test('account reads scope shared USDC and side capacity to the connected wallet and requested market', async t => {
  const address = '0x' + 'ab'.repeat(20);
  const usdc = { token: 0, coin: 'USDC', total: '10000', hold: '250' };
  const data = { ...xyzActive, user: address, availableToTrade: ['9750', '9600'], maxTradeSzs: ['48.75', '48'] };
  const responses = {
    clearinghouseState: { ...state, marginSummary: { accountValue: '0' }, withdrawable: '0' }, openOrders: [],
    userAbstraction: 'unifiedAccount', activeAssetData: data,
    spotClearinghouseState: { balances: [{ coin: 'PRIVATE', token: 3, total: '300' }, usdc],
      tokenToAvailableAfterMaintenance: [[3, '300'], [0, '9600']] },
  };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, ...body });
    return { ok: true, json: async () => responses[body.type] };
  });
  async function read() {
    const visit = new HyperliquidVisit({ address, verify: async () => {} }, async () => limits);
    await visit.request('hlConnect', JSON.stringify({ method: 'connect' }));
    const account = params => visit.request('hlRead', JSON.stringify({ method: 'account', params }));
    await assert.rejects(account({ coin: 'other:TSLA' }), /Invalid/);
    await assert.rejects(account({ coin: data.coin, user: address }), /Invalid/);
    const result = JSON.parse(await account({ coin: data.coin }));
    visit.stop();
    return result;
  }
  const result = await read();
  assert.equal(result.abstraction, 'unifiedAccount');
  assert.equal(result.withdrawable, '0');
  assert.equal(result.xyz.withdrawable, '0');
  assert.deepEqual(result.usdc, { total: '10000', hold: '250', available: '9600' });
  assert.deepEqual(result.active, { coin: data.coin, mode: 'isolated', leverage: 2,
    availableToTrade: data.availableToTrade, maxTradeSzs: data.maxTradeSzs });
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  assert.ok(calls.every(c => c.url === 'https://api.hyperliquid.xyz/info' && c.user === address));
  assert.equal(calls.find(c => c.type === 'activeAssetData').coin, 'xyz:TSLA');
  for (const bad of [{ user: '0x'+'ff'.repeat(20) }, { coin: 'BTC' }, { availableToTrade: ['1', 'NaN'] }]) {
    responses.activeAssetData = { ...data, ...bad };
    assert.equal((await read()).active, null);
  }
});

// Drive the same worker as the browser. All exchange I/O is intercepted, even
// in the failure paths. Neither wallet has funds or any exchange registration.
test('agent reuse, replacement, cancellation and visit teardown with the real signer', async t => {
  const { Worker } = await import('node:worker_threads');
  const { generatePrivateKey, privateKeyToAccount } = await import('viem/accounts');
  const { recoverTypedDataAddress } = await import('viem');
  const { createL1ActionHash } = await import('@nktkas/hyperliquid/signing');
  const wallet = privateKeyToAccount(generatePrivateKey());
  const address = wallet.address.toLowerCase();
  const original = globalThis.Worker, workers = [];
  let cap = 0, registration, signed = 0, approvals = 0, posted = 0;
  globalThis.Worker = class {
    constructor(url) {
      this.thread = new Worker(`
        const { parentPort } = require('node:worker_threads');
        globalThis.self = { postMessage: value => parentPort.postMessage(value) };
        import(${JSON.stringify(url.href)}).then(() => parentPort.on('message', data => self.onmessage({ data })));
      `, { eval: true });
      this.thread.on('message', data => this.onmessage({ data }));
      this.thread.on('error', () => this.onerror());
      workers.push(this);
    }
    postMessage(message) { signed++; this.thread.postMessage(message); }
    terminate() { this.thread.terminate(); }
  };
  t.after(() => {
    for (const worker of workers) worker.terminate();
    if (original) globalThis.Worker = original;
    else delete globalThis.Worker;
  });
  const session = { address, owner: 'owner', chainId: 1, verify: async () => {}, hold() {},
    provider: { async request({ method, params }) {
      assert.equal(method, 'eth_signTypedData_v4');
      assert.equal(params[0], address);
      const typed = JSON.parse(params[1]);
      if (typed.primaryType === 'HyperliquidTransaction:ApproveBuilderFee') {
        assert.equal(typed.message.builder, builder.address);
        assert.equal(typed.message.maxFeeRate, '0.01%');
        return wallet.signTypedData(typed);
      }
      assert.equal(typed.primaryType, 'HyperliquidTransaction:ApproveAgent');
      assert.match(typed.message.agentName, /^lobby valid_until \d+$/);
      assert.equal(typed.message.hyperliquidChain, 'Mainnet');
      approvals++;
      return wallet.signTypedData(typed);
    } },
  };
  const responses = {
    userAbstraction: 'disabled', spotClearinghouseState: { balances: [] },
    perpDexs: dexs, metaAndAssetCtxs: meta, activeAssetData: { ...active, user: address }, openOrders: [],
    clearinghouseState: { ...state, time: Date.now() },
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const reply = data => ({ ok: true, json: async () => data });
    const body = JSON.parse(options.body);
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    if (url === 'https://api.hyperliquid.xyz/info') {
      if (body.type === 'maxBuilderFee') {
        assert.equal(body.user, address);
        assert.equal(body.builder, builder.address);
        return reply(cap);
      }
      if (body.type === 'extraAgents') return reply(registration ? [registration] : []);
      if (body.dex === 'xyz') {
        if (body.type === 'metaAndAssetCtxs') return reply(xyzMeta);
        if (body.type === 'openOrders') return reply([]);
        assert.equal(body.type, 'clearinghouseState');
        return reply({ ...responses.clearinghouseState, withdrawable: '12.34' });
      }
      if (body.coin === xyzBuy.coin) {
        assert.equal(body.type, 'activeAssetData');
        return reply({ ...xyzActive, user: address });
      }
      assert.ok(Object.hasOwn(responses, body.type));
      return reply(responses[body.type]);
    }
    assert.equal(url, 'https://api.hyperliquid.xyz/exchange');
    const { action, nonce, expiresAfter, signature } = body;
    if (action.type === 'approveBuilderFee') {
      assert.equal(action.builder, builder.address);
      assert.equal(action.maxFeeRate, '0.01%');
      assert.equal(action.nonce, nonce);
      assert.equal(expiresAfter, undefined);
      cap = 10;
      return reply({ status: 'ok', response: { type: 'default' } });
    }
    if (action.type === 'approveAgent') {
      assert.equal(nonce, action.nonce);
      registration = { name: 'lobby', address: action.agentAddress, validUntil: Number(action.agentName.split(' ').at(-1)) };
      return reply({ status: 'ok', response: { type: 'default' } });
    }
    posted++;
    assert.deepEqual(action, posted === 3 ? order({ builder }) : posted === 1 ? order({}) : order(xyzBuy, {
      ...snapshot, list: markets(xyzMeta, dexs), active: xyzActive,
    }));
    assert.equal(expiresAfter, nonce + 10000);
    const signer = await recoverTypedDataAddress({
      domain: { name: 'Exchange', version: '1', chainId: 1337, verifyingContract: '0x' + '00'.repeat(20) },
      types: { Agent: [{ name: 'source', type: 'string' }, { name: 'connectionId', type: 'bytes32' }] },
      primaryType: 'Agent', message: { source: 'a', connectionId: createL1ActionHash({ action, nonce, expiresAfter }) },
      signature: { ...signature, v: BigInt(signature.v) },
    });
    assert.equal(signer.toLowerCase(), registration.address);
    return reply({ status: 'ok', response: { type: 'order', data: { statuses: [{ resting: { oid: 42 } }] } } });
  });
  const connect = JSON.stringify({ method: 'connect', params: { trading: true } });
  const trade = JSON.stringify({ method: 'order', params: buy });
  const mixed = { order: 'unlimited', exposure: 400, leverage: 'unlimited' };
  const custom = { order: 5000, exposure: 25000, leverage: 20 };
  for (const order of [0, -1, 0.01, '5000', Number.MAX_SAFE_INTEGER + 1]) {
    const invalid = new HyperliquidVisit(session, async () => ({ ...custom, order }));
    await assert.rejects(invalid.request('hlConnect', connect), /Invalid/);
  }
  assert.equal(approvals, 0);
  const first = new HyperliquidVisit(session, async () => mixed);
  await assert.rejects(first.request('hlConnect', JSON.stringify({ method: 'connect',
    params: { trading: true, limits: mixed } })), /Invalid/);
  assert.deepEqual(JSON.parse(await first.request('hlConnect', connect)), { trading: true, limits: mixed });
  const old = registration.address;
  first.stop();
  await assert.rejects(first.request('hlTrade', trade), /abort/i);
  const higher = new HyperliquidVisit(session, async () => custom);
  assert.deepEqual(JSON.parse(await higher.request('hlConnect', connect)), { trading: true, limits: custom });
  higher.stop();
  let review = () => limits;
  const next = new HyperliquidVisit(session, async () => review());
  await assert.rejects(next.request('hlTrade', trade), /Connect/);
  assert.deepEqual(JSON.parse(await next.request('hlConnect', connect)), { trading: true, limits });
  assert.equal(approvals, 1);
  review = () => { throw new DOMException('Cancelled', 'AbortError'); };
  await assert.rejects(next.request('hlTrade', trade), /Cancelled/);
  review = () => { responses.openOrders = open; return limits; };
  await assert.rejects(next.request('hlTrade', trade), /exposure/);
  responses.openOrders = [];
  assert.equal(signed, 0);
  review = () => limits;
  assert.equal(await next.request('hlTrade', trade), '{"status":"resting","results":[{"status":"resting","id":42}]}');
  const portfolio = JSON.parse(await next.request('hlRead', JSON.stringify({ method: 'account' })));
  assert.equal(portfolio.xyz.withdrawable, '12.34');
  assert.equal(portfolio.abstraction, 'disabled');
  assert.equal(portfolio.active, null);
  assert.equal(portfolio.usdc.total, '0');
  const tradeXYZ = JSON.stringify({ method: 'order', params: { ...buy, ...xyzBuy } });
  await assert.rejects(next.request('hlTrade', tradeXYZ.replace('xyz:', 'other:')), /Invalid/);
  assert.equal(JSON.parse(await next.request('hlTrade', tradeXYZ)).status, 'resting');
  const paid = JSON.stringify({ method: 'order', params: { ...buy, builder } });
  const approve = JSON.stringify({ method: 'approveBuilderFee', params: builder });
  await assert.rejects(next.request('hlTrade', paid), /separately/);
  review = () => { throw new DOMException('Cancelled', 'AbortError'); };
  await assert.rejects(next.request('hlTrade', approve), /Cancelled/);
  assert.equal(cap, 0);
  review = () => limits;
  assert.equal(JSON.parse(await next.request('hlTrade', approve)).status, 'accepted');
  assert.equal(signed, 2);
  assert.equal(JSON.parse(await next.request('hlTrade', paid)).status, 'resting');
  registration.address = address;
  await assert.rejects(next.request('hlTrade', trade), /replaced/);
  const fresh = new HyperliquidVisit(session, async () => review());
  await fresh.request('hlConnect', connect);
  assert.equal(approvals, 2);
  assert.notEqual(registration.address, old);
  review = () => { fresh.stop(); return limits; };
  await assert.rejects(fresh.request('hlTrade', trade), /abort/i);
  registration = undefined;
  const expired = new HyperliquidVisit(session, async (_, __, ___, ____, title) => {
    if (title.startsWith('Approve')) throw new Error('Cancelled');
    return limits;
  });
  await assert.rejects(expired.request('hlConnect', connect), /Cancelled/);
  assert.equal(signed, 3);
  assert.equal(posted, 3);
});

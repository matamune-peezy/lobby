// Grants belong to a WalletVisit. The only state shared across visits in
// this tab is the short-lived worker for an already approved account.
import type { ActiveAssetDataResponse, ClearinghouseStateResponse, ExtraAgentsResponse, MetaAndAssetCtxsResponse, OpenOrdersResponse, PerpDexsResponse, SpotClearinghouseStateResponse } from '@nktkas/hyperliquid/api/info';
import { recoverTypedDataAddress } from 'viem';
import { ApproveAgentTypes, ApproveBuilderFeeTypes } from '@nktkas/hyperliquid/api/exchange';
import { signUserSignedAction, type Signature } from '@nktkas/hyperliquid/signing';
import { defaultLimits, reviewHyperliquid, type Limits } from '../../ui/WalletDialog';
import { Refusal, type Provider } from './WalletVisit';
import { account, builderFee, fields, markets, prepare, requireValue } from './HyperliquidOrders';

type Session = {
  provider: Provider; address: string; chainId: number; owner: string;
  hold(open: boolean): void; verify(): Promise<void>;
};
type Agent = { worker: Worker; address: string; expires: number; timer: ReturnType<typeof setTimeout> };
const agents = new Map<string, Agent>();
const name = 'lobby';
const uncertain = 'Status unknown. Check Hyperliquid before retrying.';

function checkCoin(coin: unknown): asserts coin is string {
  requireValue(typeof coin === 'string' && /^(?:xyz:)?[A-Za-z0-9_-]{1,24}$/.test(coin));
}

function amount(value: unknown): value is string {
  return typeof value === 'string' && /^-?\d{1,20}(?:\.\d{1,20})?$/.test(value);
}

function retire(user: string, agent: Agent) {
  if (agents.get(user) === agent) agents.delete(user);
  clearTimeout(agent.timer);
  agent.worker.terminate();
}

function receive<T>(worker: Worker) {
  return new Promise<T>((resolve, reject) => {
    const fail = () => {
      clearTimeout(timer);
      reject(new Refusal('Agent unavailable. Reconnect Hyperliquid.'));
    };
    const timer = setTimeout(fail, 10000);
    worker.onerror = fail;
    worker.onmessage = ({ data }) => {
      clearTimeout(timer);
      if (!data) fail();
      else resolve(data);
    };
  });
}

async function post<T>(path: 'info' | 'exchange', body: unknown, visit: AbortSignal): Promise<T> {
  visit.throwIfAborted();
  try {
    const response = await fetch('https://api.hyperliquid.xyz/' + path, {
      method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
      signal: AbortSignal.any([visit, AbortSignal.timeout(8000)]),
    });
    if (!response.ok) throw new Error();
    return await response.json();
  } catch {
    throw new Refusal(path === 'exchange' ? uncertain : 'Hyperliquid data unavailable.');
  }
}

// Never relay raw exchange responses, errors or signatures to the caller.
export function outcome(raw: unknown, type: string, count: number) {
  type Status = { resting?: { oid: number }; filled?: { oid: number; totalSz: string; avgPx: string }; error?: string };
  const data = raw as { status: string; response?: { type: string; data?: { statuses?: (Status | string)[] } } };
  if (data?.status === 'err') throw new Refusal('Hyperliquid rejected this request.');
  const expected = type === 'order' || type === 'cancel' ? type : 'default';
  requireValue(data?.status === 'ok' && data.response?.type === expected, uncertain);
  if (expected === 'default') return { status: 'accepted' };
  const statuses = data.response.data?.statuses;
  requireValue(Array.isArray(statuses) && statuses.length === count, uncertain);
  const results = statuses.map(s => {
    if (s === 'success' && type === 'cancel') return { status: 'cancelled' };
    if (s === 'waitingForFill' || s === 'waitingForTrigger') return { status: s };
    if (typeof s === 'object' && s) {
      if (typeof s.error === 'string') return { status: 'rejected' };
      if (s.resting && Number.isSafeInteger(s.resting.oid)) return { status: 'resting', id: s.resting.oid };
      if (s.filled && Number.isSafeInteger(s.filled.oid) && Number(s.filled.totalSz) > 0 && Number(s.filled.avgPx) > 0)
        return { status: 'filled', id: s.filled.oid, size: s.filled.totalSz, price: s.filled.avgPx };
    }
    throw new Refusal(uncertain);
  });
  return { status: results[0].status, results };
}

export class HyperliquidVisit {
  readonly session: Session;
  readonly review: typeof reviewHyperliquid;
  #stop = new AbortController();
  #connected = false;
  #limits?: Limits;
  #agent?: Agent;
  #nextRead = 0;

  constructor(session: Session, review = reviewHyperliquid) {
    this.session = session;
    this.review = review;
  }

  stop() {
    this.#stop.abort();
    this.#agent = undefined;
    this.#connected = false;
  }

  #info<T>(type: string, options: { coin?: string; dex?: 'xyz'; builder?: string } = {}) {
    const user = type === 'metaAndAssetCtxs' || type === 'perpDexs' ? undefined : this.session.address;
    return post<T>('info', { type, user, ...options }, this.#stop.signal);
  }

  async #exchange(body: { action: Record<string, unknown>; nonce: number; signature: Signature; expiresAfter?: number }) {
    const result = await post('exchange', body, this.#stop.signal);
    const { type, orders } = body.action;
    return outcome(result, String(type), Array.isArray(orders) ? orders.length : 1);
  }

  async #registered(agent: Agent) {
    const entries = await this.#info<ExtraAgentsResponse>('extraAgents');
    const matches = entries.filter(item => item.name === name);
    const found = matches[0];
    return matches.length === 1 && found.address.toLowerCase() === agent.address &&
      found.validUntil !== null && Math.abs(found.validUntil - agent.expires) < 1000 && found.validUntil > Date.now() + 10000 && agent.expires > Date.now() + 10000;
  }

  async #enable() {
    const { address, provider, chainId, owner, hold, verify } = this.session;
    const signal = this.#stop.signal;
    const previous = agents.get(address);
    if (previous) {
      if (await this.#registered(previous)) return previous;
      retire(address, previous);
    }
    const worker = new Worker(new URL('./HyperliquidWorker.ts', import.meta.url), { type: 'module' });
    try {
      const agentAddress = await receive<string>(worker);
      requireValue(/^0x[a-f0-9]{40}$/.test(agentAddress));
      const expires = Date.now() + 3600000;
      await this.review(owner, signal, hold, address, 'Approve a trading agent?', [
        'This replaces any agent named “lobby”, including one in another tab. Check this address in your wallet.',
        agentAddress, 'Expires ' + new Date(expires).toLocaleString() + '. The key stays in this tab’s memory.',
        'The agent can trade this account. Lobby enforces any limits you kept for this visit. Leaving ends block access. Open orders and exchange approval remain until cancelled, replaced or expired.',
      ], 'Continue in wallet');
      await verify();
      signal.throwIfAborted();
      const nonce = Date.now();
      requireValue(expires - nonce > 60000, 'Approval timed out. Reconnect.');
      const action = {
        type: 'approveAgent', signatureChainId: ('0x' + chainId.toString(16)) as `0x${string}`,
        hyperliquidChain: 'Mainnet', agentAddress, agentName: name + ' valid_until ' + expires, nonce,
      };
      const signature = await signUserSignedAction({
        wallet: {
          address: address as `0x${string}`,
          async signTypedData(typed: unknown) {
            const signature = await provider.request({ method: 'eth_signTypedData_v4', params: [address, JSON.stringify(typed)] });
            requireValue(typeof signature === 'string' && /^0x[a-fA-F0-9]{130}$/.test(signature));
            return signature as `0x${string}`;
          },
        },
        action, types: ApproveAgentTypes,
      });
      const signer = await recoverTypedDataAddress({
        domain: { name: 'HyperliquidSignTransaction', version: '1', chainId,
          verifyingContract: '0x0000000000000000000000000000000000000000' },
        types: ApproveAgentTypes, primaryType: 'HyperliquidTransaction:ApproveAgent',
        message: { hyperliquidChain: 'Mainnet', agentName: action.agentName, agentAddress: agentAddress as `0x${string}`, nonce: BigInt(nonce) },
        signature: { r: signature.r, s: signature.s, v: BigInt(signature.v) },
      });
      requireValue(signer.toLowerCase() === address, 'Approval signed by another account.');
      await verify();
      requireValue(Date.now() - nonce < 120000, 'Approval timed out. Reconnect.');
      await this.#exchange({ action, nonce, signature });
      const agent: Agent = { worker, address: agentAddress, expires,
        timer: setTimeout(() => retire(address, agent), expires - Date.now()) };
      try {
        requireValue(await this.#registered(agent), 'Could not verify the new agent. Check Hyperliquid.');
        signal.throwIfAborted();
        agents.set(address, agent);
        return agent;
      } catch (error) {
        retire(address, agent);
        throw error;
      }
    } catch (error) {
      worker.terminate();
      throw error;
    }
  }

  async #markets() {
    const [native, xyz, dexs] = await Promise.all([
      this.#info<MetaAndAssetCtxsResponse>('metaAndAssetCtxs'),
      this.#info<MetaAndAssetCtxsResponse>('metaAndAssetCtxs', { dex: 'xyz' }),
      this.#info<PerpDexsResponse>('perpDexs'),
    ]);
    return [...markets(native), ...markets(xyz, dexs)];
  }

  async #portfolio(withOrders: boolean) {
    const read = async (dex?: 'xyz') => {
      const [state, open] = await Promise.all([
        this.#info<ClearinghouseStateResponse>('clearinghouseState', { dex }),
        withOrders ? this.#info<OpenOrdersResponse>('openOrders', { dex }) : [],
      ]);
      return { state, open };
    };
    const [native, xyz] = await Promise.all([read(), read('xyz')]);
    return { native, xyz };
  }

  // Unified accounts share USDC across venues. Expose only USDC, never the spot holdings list.
  async #usdc() {
    const spot = await this.#info<SpotClearinghouseStateResponse>('spotClearinghouseState');
    const usdc = spot.balances.find(b => 'token' in b && b.token === 0 && b.coin === 'USDC');
    const total = usdc ? usdc.total : '0', hold = usdc ? usdc.hold : '0';
    const available = spot.tokenToAvailableAfterMaintenance?.find(([token]) => token === 0)?.[1];
    requireValue(amount(total) && amount(hold) && (available === undefined || amount(available)));
    return { total, hold, available };
  }

  async #capacity(coin: string) {
    const data = await this.#info<ActiveAssetDataResponse>('activeAssetData', { coin });
    const { leverage, availableToTrade, maxTradeSzs } = data;
    requireValue(data.user.toLowerCase() === this.session.address && data.coin === coin &&
      ['cross', 'isolated'].includes(leverage.type) && Number.isSafeInteger(leverage.value) && leverage.value > 0 &&
      [availableToTrade, maxTradeSzs].every(pair => Array.isArray(pair) && pair.length === 2 &&
        pair.every(n => amount(n) && Number(n) >= 0)));
    return { coin, mode: leverage.type, leverage: leverage.value, availableToTrade, maxTradeSzs };
  }

  async #balances(coin?: string) {
    // Keep positions and cancellations accessible if a supplemental read fails.
    const [mode, usdc, active] = await Promise.all([
      this.#info<string>('userAbstraction').catch(() => null),
      this.#usdc().catch(() => null),
      coin ? this.#capacity(coin).catch(() => null) : null,
    ]);
    const abstraction = mode && ['unifiedAccount', 'portfolioMargin', 'default', 'disabled', 'dexAbstraction'].includes(mode)
      ? mode : null;
    return { abstraction, usdc, active };
  }

  async #snapshot(coin: string) {
    const [list, { native, xyz }, active] = await Promise.all([
      this.#markets(), this.#portfolio(true), this.#info<ActiveAssetDataResponse>('activeAssetData', { coin }),
    ]);
    requireValue(active.user.toLowerCase() === this.session.address &&
      [native, xyz].every(({ state }) => Math.abs(Date.now() - state.time) < 30000), 'Account data stale. Try again.');
    const isXYZ = coin.startsWith('xyz:');
    return { list, state: isXYZ ? xyz.state : native.state, otherState: isXYZ ? native.state : xyz.state,
      open: [...native.open, ...xyz.open], active };
  }

  async #approveBuilderFee(params: unknown) {
    const { b: builder, rate: maxFeeRate } = builderFee(params);
    const { owner, address, chainId, provider, verify, hold } = this.session;
    const signal = this.#stop.signal;
    await this.review(owner, signal, hold, address, 'Set Hyperliquid builder fee limit?', [
      'Builder address', builder, 'New maximum · ' + maxFeeRate + ' of fill value in addition to exchange fees.',
      'This replaces the account limit for this builder across apps and persists after leaving. Revoke on Hyperliquid. No order is placed.',
    ], 'Continue in wallet');
    await verify();
    signal.throwIfAborted();
    const nonce = Date.now();
    const action = { type: 'approveBuilderFee', signatureChainId: ('0x' + chainId.toString(16)) as `0x${string}`,
      hyperliquidChain: 'Mainnet', maxFeeRate, builder, nonce };
    const signature = await signUserSignedAction({
      wallet: {
        address: address as `0x${string}`,
        async signTypedData(typed: unknown) {
          const signature = await provider.request({ method: 'eth_signTypedData_v4', params: [address, JSON.stringify(typed)] });
          requireValue(typeof signature === 'string' && /^0x[a-fA-F0-9]{130}$/.test(signature));
          return signature as `0x${string}`;
        },
      },
      action, types: ApproveBuilderFeeTypes,
    });
    const signer = await recoverTypedDataAddress({
      domain: { name: 'HyperliquidSignTransaction', version: '1', chainId,
        verifyingContract: '0x0000000000000000000000000000000000000000' },
      types: ApproveBuilderFeeTypes, primaryType: 'HyperliquidTransaction:ApproveBuilderFee',
      message: { hyperliquidChain: 'Mainnet', maxFeeRate, builder, nonce: BigInt(nonce) },
      signature: { r: signature.r, s: signature.s, v: BigInt(signature.v) },
    });
    requireValue(signer.toLowerCase() === address, 'Approval signed by another account.');
    await verify();
    signal.throwIfAborted();
    requireValue(Date.now() - nonce < 120000, 'Approval timed out. Reconnect.');
    return this.#exchange({ action, nonce, signature });
  }

  async #trade(method: string, params: unknown) {
    const { owner, address, verify, hold } = this.session;
    const signal = this.#stop.signal;
    const agent = this.#agent, limits = this.#limits;
    requireValue(agent && limits && agents.get(address) === agent, 'Enable trading first.');
    if (method === 'approveBuilderFee') return this.#approveBuilderFee(params);
    requireValue(['order', 'margin', 'leverage', 'cancel'].includes(method));
    const coin = (params as { coin?: unknown })?.coin;
    checkCoin(coin);
    const first = prepare(method, params, limits, await this.#snapshot(coin));
    if (first.action.builder) {
      const { b, f } = first.action.builder as { b: string; f: number };
      const cap = await this.#info<number>('maxBuilderFee', { builder: b });
      requireValue(Number.isSafeInteger(cap) && cap >= f, 'Approve the builder fee separately first.');
    }
    const started = Date.now();
    await this.review(owner, signal, hold, address, first.title, [first.settings, ...first.details,
      'Real funds. Check your account after submission.'], 'Confirm on mainnet');
    await verify();
    const [snapshot, valid] = await Promise.all([this.#snapshot(coin), this.#registered(agent)]);
    if (!valid) {
      retire(address, agent);
      throw new Refusal('Agent expired or replaced. Reconnect.');
    }
    const price = (first.action.orders as { p: string }[] | undefined)?.[0]?.p;
    const fresh = prepare(method, params, limits, snapshot, price);
    requireValue(fresh.settings === first.settings && JSON.stringify(fresh.action) === JSON.stringify(first.action) &&
      Date.now() - started < 60000, 'Review expired or account changed. Review again.');
    signal.throwIfAborted();
    const nonce = Date.now(), expiresAfter = nonce + 10000;
    agent.worker.postMessage({ action: first.action, nonce, expiresAfter });
    const signature = await receive<Signature>(agent.worker).catch(error => { retire(address, agent); throw error; });
    await verify();
    requireValue(Date.now() < expiresAfter && agents.get(address) === agent, 'Agent or order expired.');
    return this.#exchange({ action: first.action, nonce, expiresAfter, signature });
  }

  async request(op: 'hlConnect' | 'hlRead' | 'hlTrade', data: string): Promise<string> {
    requireValue(data.length < 2048);
    const body: unknown = JSON.parse(data);
    fields(body, ['method', 'params']);
    const { method, params } = body;
    requireValue(typeof method === 'string');
    const { address, owner, hold, verify } = this.session;
    const signal = this.#stop.signal;
    const locked = <T>(fn: () => Promise<T>) => {
      requireValue(navigator.locks, 'Trading needs a secure browser with Web Locks.');
      return navigator.locks.request('lobby-hl-' + address, { ifAvailable: true }, lock => {
        requireValue(lock, 'Finish the request in your other tab first.');
        signal.throwIfAborted();
        return fn();
      });
    };
    signal.throwIfAborted();
    if (op !== 'hlConnect') requireValue(this.#connected, 'Connect Hyperliquid first.');
    if (op === 'hlConnect') {
      requireValue(method === 'connect' && !this.#connected);
      const options = params === undefined ? {} : params;
      fields(options, ['trading']);
      const { trading = false } = options;
      requireValue(typeof trading === 'boolean');
      await verify();
      const lines = ['During this visit, the block can read your account mode, USDC balance, perp balances, trading capacity, positions and orders on Hyperliquid and Trade.xyz. Its author can copy this data.'];
      if (trading) lines.unshift('You’ll review each action in Lobby. Setting these limits won’t place an order.');
      const limits = await this.review(owner, signal, hold, address, trading ? 'Set trading limits' : 'Share account data?',
        lines, trading ? 'Allow trade requests' : 'Allow reading', trading);
      await verify();
      if (trading) {
        for (const key of Object.keys(defaultLimits) as (keyof Limits)[]) {
          const value = limits[key];
          requireValue(value === 'unlimited' || (Number.isSafeInteger(value) && value > 0));
        }
        this.#agent = await locked(() => this.#enable());
        this.#limits = limits;
      }
      signal.throwIfAborted();
      this.#connected = true;
      return JSON.stringify({ trading, limits: this.#limits });
    }
    if (op === 'hlTrade') {
      await verify();
      return JSON.stringify(await locked(() => this.#trade(method, params)));
    }
    requireValue(['account', 'positions', 'markets'].includes(method));
    let coin: string | undefined;
    if (params !== undefined) {
      requireValue(method === 'account');
      fields(params, ['coin']);
      checkCoin(params.coin);
      coin = params.coin;
    }
    requireValue(Date.now() >= this.#nextRead, 'Wait a second before refreshing.');
    this.#nextRead = Date.now() + 1000;
    await verify();
    let result;
    if (method === 'markets') {
      result = (await this.#markets()).map(({ coin, mark, szDecimals, maxLeverage }) =>
        ({ coin, mark, szDecimals, maxLeverage }));
    } else {
      const [{ native, xyz }, balances] = await Promise.all([
        this.#portfolio(method === 'account'), method === 'account' ? this.#balances(coin) : null,
      ]);
      const primary = account(native.state, native.open);
      const extra = account(xyz.state, xyz.open);
      const positions = [...primary.positions, ...extra.positions];
      result = method === 'positions' ? positions : {
        ...balances, equity: primary.equity, withdrawable: primary.withdrawable,
        xyz: { equity: extra.equity, withdrawable: extra.withdrawable },
        positions, orders: [...primary.orders, ...extra.orders],
      };
    }
    await verify();
    signal.throwIfAborted();
    const json = JSON.stringify(result);
    requireValue(json.length <= 65536, 'Account or market list too large.');
    return json;
  }
}

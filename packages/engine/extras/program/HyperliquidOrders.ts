// Build canonical L1 actions from a small set of intentions. Never spread a
// block's object into an exchange request, even after checking the method.
import type { ActiveAssetDataResponse, ClearinghouseStateResponse, MetaAndAssetCtxsResponse, OpenOrdersResponse, PerpDexsResponse } from '@nktkas/hyperliquid/api/info';
import type { Limits } from '../../ui/WalletDialog';
import { Refusal } from './WalletVisit';

export function requireValue(condition: unknown, message = 'Invalid Hyperliquid request.'): asserts condition {
  if (!condition) throw new Refusal(message);
}

export function fields(input: unknown, allowed: string[]): asserts input is Record<string, unknown> {
  requireValue(input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).every(key => allowed.includes(key)));
}

// Hyperliquid expresses builder fees in tenths of one basis point.
export function builderFee(input: unknown) {
  fields(input, ['address', 'feeTenthsBps']);
  const { address, feeTenthsBps: f } = input;
  requireValue(typeof address === 'string' && /^0x[0-9a-fA-F]{40}$/.test(address) && !/^0x0{40}$/.test(address),
    'Invalid builder address.');
  requireValue(typeof f === 'number' && Number.isSafeInteger(f) && f >= 1 && f <= 100,
    'Builder fee must be between 0.001% and 0.1%.');
  return { b: address.toLowerCase() as `0x${string}`, f, rate: f / 1000 + '%' };
}

const unit = 100000000n;
function units(s: unknown, decimals = 8) {
  requireValue(typeof s === 'string' && /^(0|[1-9]\d{0,14})(\.\d{1,8})?$/.test(s), 'Invalid decimal amount.');
  const [whole, fraction = ''] = s.split('.');
  requireValue(fraction.replace(/0+$/, '').length <= decimals, 'Too many decimal places.');
  return BigInt(whole + fraction.padEnd(8, '0'));
}

function decimal(n: bigint) {
  const s = n.toString().padStart(9, '0');
  return s.slice(0, -8) + ('.' + s.slice(-8)).replace(/\.?0+$/, '');
}

export function markets([meta, contexts]: MetaAndAssetCtxsResponse, dexs?: PerpDexsResponse) {
  let base = 0;
  if (dexs !== undefined) {
    const index = dexs.findIndex(d => d?.name === 'xyz');
    requireValue(index > 0 && dexs.filter(d => d?.name === 'xyz').length === 1 &&
      meta.collateralToken === 0 && meta.universe.length <= 10000, 'Trade.xyz metadata unavailable.');
    // The exchange counts every slot, including delisted markets, in each DEX.
    base = 100000 + index * 10000;
  }
  const symbol = base ? /^xyz:[A-Za-z0-9_-]{1,24}$/ : /^[A-Za-z0-9_-]{1,24}$/;
  return meta.universe.flatMap(({ name: coin, isDelisted, maxLeverage, szDecimals, onlyIsolated, marginMode }, asset) => {
    if (isDelisted || !symbol.test(coin)) return [];
    const mark = contexts[asset].markPx;
    requireValue(Number.isInteger(szDecimals) && szDecimals >= 0 && szDecimals <= 6 &&
      Number.isSafeInteger(maxLeverage) && maxLeverage > 0 && units(mark) > 0n, 'Invalid market data.');
    return [{ coin, asset: base + asset, mark, maxLeverage, szDecimals, isolatedOnly: !!(onlyIsolated || marginMode) }];
  });
}

export function account(state: ClearinghouseStateResponse, open: OpenOrdersResponse) {
  return {
    equity: state.marginSummary.accountValue, withdrawable: state.withdrawable,
    positions: state.assetPositions.map(({ position: p }) => ({
      coin: p.coin, size: p.szi, entry: p.entryPx, pnl: p.unrealizedPnl, margin: p.marginUsed,
      leverage: p.leverage.value, mode: p.leverage.type, liquidation: p.liquidationPx,
    })),
    orders: open.map(o => ({ coin: o.coin, id: o.oid, size: o.sz, price: o.limitPx,
      side: o.side === 'B' ? 'buy' : 'sell', reduceOnly: !!o.reduceOnly })),
  };
}

type Snapshot = {
  list: ReturnType<typeof markets>; state: ClearinghouseStateResponse; open: OpenOrdersResponse;
  otherState: ClearinghouseStateResponse; active: ActiveAssetDataResponse;
};
export type Review = { action: Record<string, unknown>; title: string; details: string[]; settings: string };

export function prepare(method: string, input: unknown, limits: Limits,
    { list, state, otherState, open, active }: Snapshot, fixedPrice?: string): Review {
  fields(input, ['coin', 'id', 'mode', 'leverage', 'amount', 'side', 'type', 'price', 'size', 'reduceOnly', 'tif', 'tp', 'sl', 'builder']);
  const { coin, side, type, mode, leverage } = input;
  const market = list.find(m => m.coin === coin);
  requireValue(market && coin === active.coin, 'Market unavailable.');
  const { asset, mark, szDecimals, maxLeverage } = market;
  const leverageCap = limits.leverage === 'unlimited' ? maxLeverage : Math.min(maxLeverage, limits.leverage);
  const position = state.assetPositions.find(p => p.position.coin === coin)?.position;
  const current = active.leverage;
  requireValue(['cross', 'isolated'].includes(current.type) && Number.isSafeInteger(current.value) && current.value > 0);
  const settings = current.type + ' ' + current.value + '× · Position ' + (position?.szi ?? '0') + ' ' + coin;
  const review = (action: Review['action'], title: string, ...details: string[]) =>
    ({ action, title, details, settings });
  if (method === 'cancel') {
    fields(input, ['coin', 'id']);
    const found = open.find(o => o.coin === coin && o.oid === input.id);
    requireValue(found && Number.isSafeInteger(found.oid), 'Order no longer open.');
    return review({ type: 'cancel', cancels: [{ a: asset, o: found.oid }] }, 'Cancel ' + coin + ' order?',
      '#' + found.oid + ' · ' + (found.side === 'B' ? 'Buy ' : 'Sell ') + found.sz + ' at $' + found.limitPx,
      found.reduceOnly ? 'Reduce only. Cancelling may remove protection.' : 'Any filled amount remains open.');
  }
  if (method === 'leverage') {
    fields(input, ['coin', 'mode', 'leverage']);
    requireValue((mode === 'cross' || mode === 'isolated') && typeof leverage === 'number' &&
      Number.isInteger(leverage) && leverage >= 1 && leverage <= leverageCap, 'Invalid leverage or mode.');
    requireValue(!market.isolatedOnly || mode === 'isolated', 'This market requires isolated margin.');
    requireValue(!position && !open.some(o => o.coin === coin), 'Change leverage only on a flat market with no orders.');
    return review({ type: 'updateLeverage', asset, isCross: mode === 'cross', leverage }, 'Change ' + coin + ' leverage?',
      mode + ' · ' + leverage + '×', 'This changes your account setting for future orders.');
  }
  if (method === 'margin') {
    fields(input, ['coin', 'amount']);
    requireValue(position && current.type === 'isolated', 'An isolated position is required.');
    const amount = units(input.amount, 6);
    requireValue(amount > 0n, 'Enter a positive amount of margin.');
    requireValue(limits.order === 'unlimited' || amount <= BigInt(limits.order) * unit,
      'Your order limit also caps each margin addition at $' + limits.order + '.');
    const ntli = Number(amount / 100n);
    requireValue(Number.isSafeInteger(ntli), 'Margin amount too large to represent exactly.');
    return review({ type: 'updateIsolatedMargin', asset, isBuy: Number(position.szi) > 0, ntli },
      'Add ' + coin + ' margin?', 'Move ' + decimal(amount) + ' USDC to this isolated position. This increases capital at risk.');
  }
  requireValue(method === 'order');
  fields(input, ['coin', 'side', 'type', 'price', 'size', 'reduceOnly', 'tif', 'tp', 'sl', 'mode', 'leverage', 'builder']);
  const buy = side === 'buy', reduce = input.reduceOnly === true;
  requireValue((buy || side === 'sell') && (type === 'market' || type === 'limit') &&
    (input.reduceOnly === undefined || typeof input.reduceOnly === 'boolean'));
  const size = units(input.size, szDecimals);
  requireValue(size > 0n, 'Size below market precision.');
  if (reduce) {
    requireValue(position && buy === (Number(position.szi) < 0) && size <= units(position.szi.replace(/^-/, '')) &&
      input.tp === undefined && input.sl === undefined, 'Invalid reduction.');
  } else {
    requireValue(!market.isolatedOnly || current.type === 'isolated', 'This market requires isolated margin.');
    requireValue(current.value <= leverageCap && (mode === undefined || mode === current.type) &&
      (leverage === undefined || leverage === current.value), 'Apply your leverage and margin mode first.');
  }
  const validPrice = (value: unknown) => {
    const n = units(value, 6 - szDecimals);
    requireValue(n > 0n && (n % unit === 0n || n.toString().replace(/0+$/, '').length <= 5), 'Invalid price precision.');
    return n;
  };
  // Round toward the mark so the signed IOC never exceeds the displayed slippage bound.
  const bound = (base: bigint, isBuy: boolean, pct: number) => {
    const raw = base * BigInt(100 + (isBuy ? pct : -pct));
    const tick = 10n ** BigInt(Math.min(8, Math.max(2 + szDecimals, (raw / 100n).toString().length - 5)));
    return (raw + (isBuy ? 0n : tick * 100n - 1n)) / (tick * 100n) * tick;
  };
  const mid = units(mark);
  const tif = type === 'market' ? 'Ioc' : input.tif ?? 'Gtc';
  requireValue(tif === 'Ioc' || tif === 'Alo' || tif === 'Gtc');
  requireValue(type === 'limit' || (input.tif === undefined && input.price === undefined));
  const price = type === 'limit' ? validPrice(input.price) : fixedPrice ? validPrice(fixedPrice) : bound(mid, buy, 1);
  requireValue(price > 0n && (type !== 'market' || (price <= bound(mid, true, 2) && price >= bound(mid, false, 2))),
    'Market moved. Review again.');
  const risk = (price > mid ? price : mid) * size;
  requireValue(limits.order === 'unlimited' || risk <= BigInt(limits.order) * unit * unit,
    'Order value exceeds your $' + limits.order + ' limit. Lobby uses the higher of the mark and limit prices.');
  if (!reduce && limits.exposure !== 'unlimited') {
    let gross = (units(state.marginSummary.totalNtlPos) + units(otherState.marginSummary.totalNtlPos)) * unit;
    for (const order of open) {
      if (order.reduceOnly) continue;
      const ref = units(list.find(m => m.coin === order.coin)?.mark);
      const limit = units(order.limitPx);
      gross += units(order.sz) * (limit > ref ? limit : ref);
    }
    requireValue(gross + risk <= BigInt(limits.exposure) * unit * unit,
      'This order would put your total exposure above $' + limits.exposure + ' across Hyperliquid and Trade.xyz.');
  }
  const orders: Record<string, unknown>[] = [
    { a: asset, b: buy, p: decimal(price), s: decimal(size), r: reduce, t: { limit: { tif } } },
  ];
  const details = [
    decimal(size) + ' ' + coin + (reduce ? ' · Reduce only' : ' · Can increase or reverse a position'),
    (type === 'market' ? 'Market · IOC' : 'Limit · ' + tif) + (buy ? ' · Pay at most $' : ' · Receive at least $') + decimal(price) + ' per unit',
    'Mark $' + mark + ' · Estimated value $' + decimal((risk + unit - 1n) / unit) + ' before fees',
  ];
  for (const tpsl of ['tp', 'sl']) {
    if (input[tpsl] === undefined) continue;
    const trigger = validPrice(input[tpsl]);
    requireValue((buy === (tpsl === 'tp')) ? trigger > price : trigger < price, 'Check TP/SL against the entry limit.');
    const cap = bound(trigger, !buy, 5);
    requireValue(cap > 0n);
    orders.push({ a: asset, b: !buy, p: decimal(cap), s: decimal(size), r: true,
      t: { trigger: { isMarket: true, triggerPx: decimal(trigger), tpsl } } });
    details.push((tpsl === 'tp' ? 'Take profit' : 'Stop loss') + ' $' + decimal(trigger) +
      ' · Reduce only · Limit $' + decimal(cap) + ' · Fill not guaranteed');
  }
  const action: Review['action'] = { type: 'order', orders, grouping: orders.length > 1 ? 'normalTpsl' : 'na' };
  if (input.builder !== undefined) {
    const { b, f, rate } = builderFee(input.builder);
    action.builder = { b, f };
    details.push('Additional builder fee · ' + rate + ' of each fill value, including any attached exits', b);
  }
  return review(action,
    (buy ? 'Buy ' : 'Sell ') + coin + '?', ...details);
}

// Browser UI only. Strings from extensions and contracts always go into text nodes.
import type { Provider } from '../extras/program/WalletVisit';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export function canPrompt() {
  return !document.hidden && !document.querySelector('dialog[open]');
}

function dialog<T>(title: string, owner: string, signal: AbortSignal, hold: (open: boolean) => void,
    fill: (box: HTMLElement, select: (item: T) => void) => void | (() => void)): Promise<T> {
  signal.throwIfAborted();
  if (!canPrompt()) throw new DOMException('Busy', 'AbortError');
  return new Promise((resolve, reject) => {
    const sheet = element('dialog');
    sheet.className = 'wallet-sheet';
    sheet.setAttribute('aria-label', title);
    const box = element('main');
    const cancel = element('button', 'Cancel');
    const source = element('small', 'Lobby  ·  Block ' + owner.slice(0, 10));
    source.title = owner;
    box.append(source, element('h2', title));
    const close = () => {
      signal.removeEventListener('abort', close);
      cleanup?.();
      sheet.close();
      sheet.remove();
      hold(false);
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    const cleanup = fill(box, (value) => { resolve(value); close(); });
    // A long signing request should open at the warning, with no action focused.
    cancel.autofocus = !box.autofocus;
    cancel.onclick = close;
    sheet.oncancel = (event) => { event.preventDefault(); close(); };
    box.append(cancel);
    sheet.append(box);
    document.body.append(sheet);
    signal.addEventListener('abort', close, { once: true });
    hold(true);
    sheet.showModal();
  });
}

export function chooseProvider(owner: string, signal: AbortSignal, hold: (open: boolean) => void) {
  return dialog<Provider>('Connect wallet', owner, signal, hold, (box, select) => {
    box.append(element('p', 'Share your public address with this block. Each transaction or signature needs a separate approval.'));
    const list = element('div');
    const empty = element('p', 'Looking for browser wallets…');
    box.append(list, empty);
    const seen = new Set<Provider>();
    const add = (provider: Provider, name: string) => {
      if (seen.has(provider) || seen.size >= 16 || typeof provider?.request !== 'function') return;
      seen.add(provider);
      empty.hidden = true;
      const button = element('button', name);
      button.append(element('small', 'Installed'));
      button.onclick = () => select(provider);
      list.append(button);
    };
    const announced = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      const name = detail?.info?.name;
      if (typeof name === 'string') add(detail.provider, name.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 40) || 'Browser wallet');
    };
    window.addEventListener('eip6963:announceProvider', announced);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    const timer = window.setTimeout(() => {
      if (seen.size) return;
      const injected = (window as Window & { ethereum?: Provider & { providers?: Provider[] } }).ethereum;
      if (injected) {
        const choices = Array.isArray(injected.providers) && injected.providers.length ? injected.providers : [injected];
        choices.forEach((provider, i) => add(provider, choices.length === 1 ? 'Browser wallet' : 'Browser wallet ' + (i + 1)));
      }
      empty.textContent = 'No injected wallet detected. Enable your wallet extension for this site and try again.';
    }, 350);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('eip6963:announceProvider', announced);
    };
  });
}

type Review = { chainId: number } & ({ from: string; to: string; data: string; value: string } | { to?: undefined });

// Labels only. All other chains work in exact base units without guessing their decimals.
const networks = new Map<number, [string, string]>([
  [1, ['Ethereum mainnet', 'ETH']],
  [10, ['OP Mainnet', 'ETH']],
  [56, ['BNB Smart Chain', 'BNB']],
  [137, ['Polygon PoS', 'POL']],
  [8453, ['Base', 'ETH']],
  [42161, ['Arbitrum One', 'ETH']],
  [43114, ['Avalanche C-Chain', 'AVAX']],
  [84532, ['Base Sepolia', 'ETH']],
  [11155111, ['Sepolia', 'ETH']],
]);

export function reviewNetwork(chainId: number, value = '0x0') {
  const label = networks.get(chainId);
  const units = BigInt(value).toString();
  if (!label) return { chain: 'Chain ' + chainId, amount: units + ' native base units' };
  const [name, symbol] = label;
  const digits = units.padStart(19, '0');
  const amount = (digits.slice(0, -18) + '.' + digits.slice(-18)).replace(/\.?0+$/, '');
  return { chain: name + ' · Chain ' + chainId, amount: amount + ' ' + symbol };
}

export function review(owner: string, signal: AbortSignal, hold: (open: boolean) => void, tx: Review) {
  const { chain, amount } = reviewNetwork(tx.chainId, tx.to ? tx.value : undefined);
  return dialog<void>(tx.to ? 'Review transaction' : 'Switch network?', owner, signal, hold, (box, select) => {
    box.append(element('p', chain));
    if (tx.to) {
      box.append(element('strong', amount + ' + gas'));
      for (const [name, address] of [['From', tx.from], ['To', tx.to]]) box.append(element('small', name), element('code', address));
      if (tx.data !== '0x') {
        // A selector can collide or a contract can behave differently. These are hints only.
        const data = tx.data.toLowerCase();
        const selector = data.slice(0, 10);
        if (data.length === 138) {
          const arg = '0x' + data.slice(10, 74);
          const n = BigInt('0x' + data.slice(74));
          if (selector === '0xd6febde8') {
            box.append(element('small', 'Matches buy(uint256, uint256) · Quantity ' + n), element('code', 'ID ' + arg));
          } else if (['0xa9059cbb', '0x095ea7b3', '0xa22cb465'].includes(selector) && /^0x0{24}/.test(arg)) {
            const action = selector === '0xa9059cbb' ? 'transfer' : selector === '0x095ea7b3' ? 'approve' : 'setApprovalForAll';
            box.append(element('small', 'Matches ' + action + '(address, …)'), element('code', '0x' + arg.slice(-40) + ' · ' + n));
          }
        }
        const details = element('details');
        details.append(element('summary', 'Call data · ' + tx.data.slice(0, 10)), element('code', tx.data));
        box.append(details, element('p', 'This contract can affect other assets and approvals. Check the effects in your wallet before signing.'));
      }
    }
    const button = element('button', 'Continue in wallet');
    button.className = 'primary';
    button.onclick = () => select();
    box.append(button);
  });
}

export function reviewTypedData(owner: string, signal: AbortSignal, hold: (open: boolean) => void,
    account: string, json: string) {
  const { domain, types, primaryType, message } = JSON.parse(json);
  return dialog<void>('Review typed signature', owner, signal, hold, (box, select) => {
    box.classList.add('typed-signature');
    box.tabIndex = -1;
    box.autofocus = true;
    box.append(element('strong', 'This block will receive your signature.'),
      element('p', 'The block can share your signature. It may grant account access or let someone spend your assets even after you leave. Only sign if you trust the block and understand every field.'),
      element('small', reviewNetwork(domain.chainId).chain), element('code', account));
    // Keep invisible and directional controls from rearranging the review.
    for (const [label, value] of [['Domain', domain], ['Message · ' + primaryType, message], ['Types', types]]) {
      const text = JSON.stringify(value, null, 2).replace(/[\p{Cf}\p{Zl}\p{Zp}]/gu,
        character => character.split('').map(c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')).join(''));
      box.append(element('small', label), element('code', text));
    }
    const button = element('button', 'Continue in wallet');
    button.className = 'primary';
    button.disabled = true;
    const timer = window.setTimeout(() => { button.disabled = false; }, 500);
    button.onclick = event => {
      if (event.isTrusted && !document.hidden && !button.disabled) select();
    };
    box.append(button);
    return () => window.clearTimeout(timer);
  });
}

export const defaultLimits = { order: 100, exposure: 500, leverage: 5 };
export type Limits = Record<keyof typeof defaultLimits, number | 'unlimited'>;

export function reviewHyperliquid(owner: string, signal: AbortSignal, hold: (open: boolean) => void,
    account: string, title: string, lines: string[], submit: string, limits = false) {
  return dialog<Limits>(title, owner, signal, hold, (box, select) => {
    box.append(element('strong', 'Hyperliquid  ·  MAINNET'), element('code', account));
    for (const line of lines) box.append(element('p', line));
    const chosen: Limits = { ...defaultLimits };
    const button = element('button', submit);
    if (limits) {
      box.classList.add('trading-limits');
      const fields: [keyof Limits, string, string, string][] = [
        ['order', 'Max order value', 'Full trade value including leverage. Also limits how much isolated margin you can add at once.',
          'Lobby won’t cap individual orders or isolated margin additions.'],
        ['exposure', 'Max total exposure', 'Counts long and short positions plus open orders on both venues. Excludes reduce-only orders.',
          'Lobby won’t cap the combined value of your positions and open orders.'],
        ['leverage', 'Max leverage', 'You can choose less leverage on each trade.',
          'You can choose up to the maximum leverage allowed by each market.'],
      ];
      const inputs = fields.map(([key, name, hint, unlimitedHint]) => {
        const row = element('div');
        row.className = 'limit-row';
        const title = element('label', name);
        const description = element('small');
        description.id = 'limit-' + key;
        const field = element('span');
        field.className = 'limit-value';
        const unit = element('span', key === 'leverage' ? '×' : '$');
        unit.setAttribute('aria-hidden', 'true');
        const input = element('input');
        input.id = title.htmlFor = 'limit-value-' + key;
        input.type = 'number';
        input.inputMode = 'numeric';
        input.setAttribute('aria-label', name + (key === 'leverage' ? ' multiplier' : ' in USD'));
        input.setAttribute('aria-describedby', description.id);
        input.min = '1';
        input.value = String(defaultLimits[key]);
        input.required = true;
        input.oninput = update;
        if (key === 'leverage') field.append(input, unit);
        else field.append(unit, input);
        const toggle = element('button', 'Unlimited');
        toggle.type = 'button';
        toggle.setAttribute('aria-label', 'Unlimited · ' + name);
        toggle.setAttribute('aria-pressed', 'false');
        toggle.setAttribute('aria-describedby', description.id);
        toggle.onclick = () => {
          input.disabled = !input.disabled;
          toggle.setAttribute('aria-pressed', String(input.disabled));
          update();
        };
        row.append(title, field, toggle, description);
        box.append(row);
        return { key, input, description, hint, unlimitedHint };
      });
      function update() {
        for (const { key, input } of inputs) {
          const value = input.valueAsNumber;
          chosen[key] = input.disabled ? 'unlimited' : value;
          input.setCustomValidity(!input.disabled && value > Number.MAX_SAFE_INTEGER ? 'Number too large to store exactly.' : '');
        }
        button.disabled = inputs.some(({ input }) => !input.disabled && !input.validity.valid);
        for (const { key, input, description, hint, unlimitedHint } of inputs) {
          input.setAttribute('aria-invalid', String(!input.disabled && !input.validity.valid));
          if (input.disabled) description.textContent = unlimitedHint;
          else if (input.validity.customError) description.textContent = input.validationMessage;
          else if (!input.validity.valid) description.textContent = 'Enter a positive whole number.';
          else if (key === 'exposure' && chosen.exposure !== 'unlimited' && chosen.order !== 'unlimited' && chosen.order > chosen.exposure) {
            description.textContent = `New positions and open orders must still fit within your $${chosen.exposure} total exposure limit.`;
          } else if (key === 'leverage' && !button.disabled && chosen.order !== 'unlimited' && chosen.leverage !== 'unlimited') {
            const { order, leverage } = chosen;
            const margin = Number((order / leverage).toFixed(2));
            description.textContent = `At ${leverage}×, a $${order} position needs about $${margin} in initial margin.`;
          } else description.textContent = hint;
        }
      }
      update();
      box.append(element('p', 'Unlimited turns off that Lobby limit for this visit. Exchange rules still apply. You can lose funds. Only continue if eligible to trade on Hyperliquid.'));
    }
    button.className = 'primary';
    // Ignore a second click from the gesture that opened the review.
    const ready = performance.now() + 500;
    button.onclick = event => {
      if (event.isTrusted && !document.hidden && !button.disabled && performance.now() >= ready) select(chosen);
    };
    box.append(button);
  });
}

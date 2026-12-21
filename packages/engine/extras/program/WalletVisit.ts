import { walletPrompt, type WalletRequest, type WalletReply } from '../../sandbox/wire';
import * as dialogs from '../../ui/WalletDialog';

export interface Provider {
  request(options: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(name: string, fn: (value: unknown) => void): void;
  removeListener?(name: string, fn: (value: unknown) => void): void;
}

const addressOf = (accounts: unknown) => {
  const address = Array.isArray(accounts) ? accounts[0] : null;
  if (typeof address !== 'string' || !/^0x[0-9a-f]{40}$/i.test(address)) throw new Error();
  return address.toLowerCase();
};

async function network(provider: Provider): Promise<number> {
  const chain = Number(await provider.request({ method: 'eth_chainId' }));
  if (!Number.isSafeInteger(chain) || chain < 1) throw new Error();
  return chain;
}

export class Refusal extends Error {}
type WalletUI = Pick<typeof dialogs, 'chooseProvider' | 'review' | 'reviewTypedData' | 'canPrompt'>;

/** Classify common simulation errors locally. Never forward the provider's full error. */
export function walletFailure(op: WalletRequest['op'] | 'simulate', error: unknown): string {
  if (error instanceof Refusal) return error.message;
  const { code, message } = (error ?? {}) as { code?: number; message?: string };
  if (code === 4001 || (error instanceof DOMException && error.name === 'AbortError')) return 'Cancelled.';
  if (op === 'switch') {
    const nested = (error as { data?: { originalError?: { code?: number } } } | null)?.data?.originalError?.code;
    if (code === 4902 || nested === 4902) return 'Add this network in your wallet, then try again.';
    if (code === 4200 || code === -32601) return 'Select the network in your wallet, then reconnect.';
  }
  if (code === 4900 || code === 4901) return 'Wallet disconnected. Reconnect and try again.';
  if (code === 4200 || code === -32601) return 'Wallet does not support this request.';
  if (code === -32005 || code === 429) return 'Wallet rate limit reached. Try again shortly.';
  if (typeof message === 'string') {
    if (/insufficient (?:funds|balance)|out[ _]?of[ _]?funds|exceeds balance|insufficient account balance/i.test(message))
      return 'Insufficient native balance for this amount and gas.';
    if (/execution reverted/i.test(message)) return 'Contract reverted. Check the current price and try again.';
  }
  if (op === 'signTypedData') return 'Signature request failed. Check your wallet and network.';
  if (op === 'balance') return 'Could not read your balance.';
  if (op === 'read') return 'Contract read failed. Try again or check the wallet RPC.';
  if (op === 'receipt') return 'Could not check confirmation. Check your wallet before retrying.';
  if (op === 'simulate') return 'Simulation failed. No transaction sent.';
  if (op === 'send') return 'Transaction status unknown. Check wallet activity before retrying.';
  return 'Wallet request failed. Check your wallet and network.';
}

/** Only these operations reach a provider. The caller never supplies an RPC method or a sender. */
export class WalletVisit {
  #connection?: { provider: Provider; address: string; chainId: number };
  #prompt = false;
  #hl?: import('./HyperliquidVisit').HyperliquidVisit;
  #endGrant() {
    this.#hl?.stop();
    this.#hl = undefined;
  }
  #switching?: number;
  #reset = () => {
    this.#endGrant();
    const old = this.#connection;
    this.#connection = undefined;
    old?.provider.removeListener?.('accountsChanged', this.#reset);
    old?.provider.removeListener?.('chainChanged', this.#chain);
    old?.provider.removeListener?.('disconnect', this.#reset);
    if (old) this.#reply(0);
  };
  #chain = (value: unknown) => {
    // Some extensions announce the requested chain after the switch promise resolves.
    const chain = Number(value);
    if (chain !== this.#switching && chain !== this.#connection?.chainId) this.#reset();
  };

  readonly owner: string;
  readonly signal: AbortSignal;
  readonly reply: (answer: WalletReply) => void;
  readonly hold: (open: boolean) => void;
  readonly ui: WalletUI;

  constructor(owner: string, signal: AbortSignal, reply: (answer: WalletReply) => void, hold: (open: boolean) => void, ui: WalletUI = dialogs) {
    this.owner = owner;
    this.signal = signal;
    this.reply = reply;
    this.hold = hold;
    this.ui = ui;
    signal.addEventListener('abort', this.#reset, { once: true });
  }

  #reply(id: number, result = '', error = '') {
    const { address = '', chainId = 0 } = this.#connection ?? {};
    if (!this.signal.aborted) this.reply({ t: 'walletResult', id, address, chainId, result, error });
  }

  async ask(request: WalletRequest, pressed: boolean) {
    if (this.signal.aborted) return;
    const { id, op } = request;
    const prompt = walletPrompt(op);
    if (this.#prompt) return this.#reply(id, '', 'Finish the previous wallet request first.');
    if (prompt && (!pressed || !this.ui.canPrompt()))
      return this.#reply(id, '', 'Press a button in the block to open your wallet.');
    this.#prompt = prompt;
    try {
      this.#reply(id, await this.#run(request));
    } catch (error) {
      this.#reply(id, '', walletFailure(op, error));
    } finally {
      if (prompt) this.#prompt = false;
    }
  }

  async #run({ op, to, data, chainId, value }: WalletRequest): Promise<string> {
    const { signal, owner, hold } = this;
    if (op === 'disconnect') {
      this.#reset();
      return '';
    }
    if (op === 'connect') {
      if (this.#connection) return this.#connection.address;
      const provider = await this.ui.chooseProvider(owner, signal, hold);
      signal.throwIfAborted();
      const address = addressOf(await provider.request({ method: 'eth_requestAccounts' }));
      signal.throwIfAborted();
      const chainId = await network(provider);
      signal.throwIfAborted();
      this.#connection = { provider, address, chainId };
      provider.on?.('accountsChanged', this.#reset);
      provider.on?.('chainChanged', this.#chain);
      provider.on?.('disconnect', this.#reset);
      return address;
    }
    const session = this.#connection;
    if (!session) throw new Refusal('Connect a wallet first.');
    const { provider, address: from } = session;
    const check = () => {
      signal.throwIfAborted();
      if (this.#connection !== session) throw new Refusal('Wallet changed. Connect again.');
      if (op !== 'switch' && this.#switching) throw new Refusal('Network is changing. Try again.');
    };
    const verifySigner = async () => {
      check();
      const active = await network(provider);
      check();
      const accounts = await provider.request({ method: 'eth_accounts' });
      check();
      if (active !== session.chainId || !Array.isArray(accounts) || !accounts.length || addressOf(accounts) !== from) {
        this.#reset();
        throw new Refusal('Wallet changed. Connect again.');
      }
    };
    if (op === 'signTypedData') {
      if (chainId < 1 || chainId !== session.chainId) throw new Refusal('Use the connected chain ID for signing.');
      const { prepareTypedData, verifySignature } = await import('./WalletTypedData');
      check();
      const { json, hash } = prepareTypedData(data, chainId);
      await verifySigner();
      await this.ui.reviewTypedData(owner, signal, hold, from, json);
      await verifySigner();
      const signature = await provider.request({ method: 'eth_signTypedData_v4', params: [from, json] });
      check();
      const result = await verifySignature(hash, signature, from);
      await verifySigner();
      return result;
    }
    if (op === 'hlConnect' || op === 'hlRead' || op === 'hlTrade') {
      const { HyperliquidVisit } = await import('./HyperliquidVisit');
      check();
      if (op === 'hlConnect') this.#endGrant();
      const visit = this.#hl ??= new HyperliquidVisit({ owner, hold, ...session, verify: verifySigner });
      const result = await visit.request(op, data);
      check();
      if (this.#hl !== visit) throw new Refusal('Hyperliquid disconnected.');
      return result;
    }
    if (chainId < 1) throw new Refusal('Specify the chain ID.');
    if (op === 'switch') {
      await this.ui.review(owner, signal, hold, { chainId });
      check();
      this.#endGrant();
      this.#switching = chainId;
      let switched = false;
      try {
        await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x' + chainId.toString(16) }] });
        switched = true;
        check();
        if (await network(provider) !== chainId || addressOf(await provider.request({ method: 'eth_accounts' })) !== from)
          throw new Refusal('Network or account changed. Connect again.');
        check();
        // A pending balance, read or receipt belongs to the old chain.
        this.#connection = { provider, address: from, chainId };
        return '';
      } catch (error) {
        if (switched) this.#reset();
        throw error;
      } finally {
        this.#switching = undefined;
      }
    }
    const verify = async () => {
      if (chainId !== session.chainId) throw new Refusal('Switch to chain ' + chainId + ' first.');
      const active = await network(provider);
      check();
      if (active !== chainId) {
        this.#reset();
        throw new Refusal('Network changed. Connect again.');
      }
    };
    await verify();
    if (op === 'balance') {
      const balance = await provider.request({ method: 'eth_getBalance', params: [from, 'latest'] });
      check();
      if (typeof balance !== 'string' || !/^0x[0-9a-f]{1,64}$/i.test(balance)) throw new Error();
      return balance;
    }
    if (op === 'receipt') {
      if (!/^0x[0-9a-f]{64}$/i.test(data)) throw new Refusal('Invalid transaction hash.');
      const receipt = await provider.request({ method: 'eth_getTransactionReceipt', params: [data] }) as { status?: string } | null;
      check();
      if (!receipt) return 'pending';
      if (receipt.status === '0x1') return 'success';
      if (receipt.status === '0x0') return 'reverted';
      throw new Error();
    }
    if (!/^0x[0-9a-f]{40}$/i.test(to) || !/^0x(?:[0-9a-f]{2})*$/i.test(data) || !/^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/i.test(value))
      throw new Refusal('Invalid transaction.');
    const call = { from, to, data, value };
    const simulate = async () => {
      const result = await provider.request({ method: 'eth_call', params: [{ ...call }, 'latest'] });
      check();
      if (typeof result !== 'string' || result.length > 65538 || !/^0x[0-9a-f]*$/i.test(result)) throw new Error();
      return result;
    };
    if (op === 'read') return simulate();
    if (op !== 'send') throw new Error();
    // A successful eth_call only checks for a revert. It does not establish that the call is safe.
    const result = await simulate().catch((error) => {
      throw new Refusal(walletFailure('simulate', error));
    });
    if (data.toLowerCase().startsWith('0xa9059cbb') && /^0x0{64}$/.test(result)) throw new Refusal('Token transfer returned false.');
    await this.ui.review(owner, signal, hold, { ...call, chainId });
    check();
    if (addressOf(await provider.request({ method: 'eth_accounts' })) !== from) throw new Refusal('Account changed. Connect again.');
    await verify();
    const hash = await provider.request({ method: 'eth_sendTransaction', params: [{ ...call, chainId: '0x' + chainId.toString(16) }] });
    if (typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error();
    return hash;
  }
}

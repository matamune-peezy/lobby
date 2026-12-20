// One ephemeral agent. Only the engine owns this worker. There is no key export,
// persistence, network access or block message port here.
import { signL1Action } from '@nktkas/hyperliquid/signing';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const wallet = privateKeyToAccount(generatePrivateKey());
let last = 0;
self.onmessage = async ({ data }) => {
  const { action, nonce, expiresAfter } = data;
  if (!['order', 'cancel', 'updateLeverage', 'updateIsolatedMargin'].includes(action.type) ||
      nonce <= last || expiresAfter !== nonce + 10000 || expiresAfter <= Date.now()) return self.postMessage(null);
  last = nonce;
  try {
    self.postMessage(await signL1Action({ wallet, action, nonce, expiresAfter }));
  } catch {
    self.postMessage(null);
  }
};
self.postMessage(wallet.address.toLowerCase());

// `--rtc-bind auto`: which address of this machine leads to a node.

import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';

import { parseBind, thisMachine } from './args.ts';
import { Refusal, codeOf, messageOf } from './errors.ts';

/**
 * The address of the interface this machine reaches a node through, given the addresses of several (ws:// or
 * wss://): prefer the first non-loopback route, then loopback for a local world. A node may have been taken off the world's list and its
 * name given up, while the file that a host begins with still has it. It gives one address of one interface, and
 * throws a `Refusal` if none of them leads anywhere.
 */
export async function addressTowards(...urls: string[]): Promise<string> {
  const missed: string[] = [];
  let loopback: string | undefined;
  for (const url of urls) {
    try {
      const address = await ownAddress(new URL(url));
      if (address !== '::1' && !address.startsWith('127.')) return address;
      loopback ??= address;
    } catch (error) {
      missed.push(`${new URL(url).hostname} (${error instanceof Refusal ? messageOf(error) : codeOf(error)})`);
    }
  }
  if (loopback) return loopback;
  throw new Refusal(`--rtc-bind auto: no address of this machine is known to lead to ${missed.join(' or ')}: name one of its addresses in place of auto`);
}

/**
 * The address of the interface that leads to one node. The system is asked by connecting a UDP socket towards the
 * node, which chooses the way and sends nothing, and the socket is closed at once.
 */
async function ownAddress({ hostname, port, protocol }: URL): Promise<string> {
  const socketPort = Number(port) || (protocol === 'wss:' ? 443 : 80);
  const node = await lookup(hostname.replace(/^\[|\]$/g, ''));
  const address = await new Promise<string>((found, failed) => {
    const socket = createSocket(node.family === 6 ? 'udp6' : 'udp4');
    socket.on('error', (error) => socket.close(() => failed(error)));
    socket.connect(socketPort, node.address, () => {
      const own = socket.address().address;
      socket.close(() => found(own));
    });
  });
  // It is held to the rules of an address that is given: one of this machine's, and never all of them.
  return parseBind(address.includes(':') ? `[${address}]` : address, thisMachine()).address;
}

/** The node answers Binding on UDP at the same public endpoint as its WebSocket. */
export function stunUrl(url: string): string {
  const { hostname, port, protocol } = new URL(url);
  return `stun:${hostname}:${port || (protocol === 'wss:' ? 443 : 80)}`;
}

export interface PeerOptions {
  /** Also try direct links to players and to hosts that are reached through a node (see `Transport.direct`). */
  direct?: boolean;
  /** Override the nodes' STUN URLs, e.g. for a reverse proxy with separate UDP ports. */
  stun?: readonly string[];
}

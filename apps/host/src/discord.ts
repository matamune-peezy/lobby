// Standalone host only. Admission lets a visitor preload a scene before they arrive.
// Count them once their feet are inside, using the same walls as the host program.
import type { Network } from '../../../packages/engine/systems/Network.ts';
import { POSE, standsInside, type BoxOfGround } from '../../../packages/engine/extras/host/HostProgramRules.ts';
import { label, readStatement } from '../../../packages/engine/extras/nostr/nostr.ts';

type Visit = {
  since: number;
  gone?: number;
  peers: Set<string>;
  name?: string;
  announced: boolean;
};

const JOIN_MS = 2_000;
const GRACE_MS = 30_000;

function plain(text: string): string {
  return [...text.replace(/[^\p{L}\p{N} '-]/gu, '')].slice(0, 24).join('').trim();
}

function duration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (!minutes) return seconds + 's';
  if (minutes < 60) return minutes + 'm';
  return Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm';
}

export function discord(network: Network, url: string, block: string, warn: (line: string) => void,
  post = fetch, now = () => performance.now()): () => void {
  if (!/^https:\/\/discord\.com\/api\/webhooks\/[0-9]+\/[A-Za-z0-9_-]+$/.test(url)) {
    warn('Invalid DISCORD_WEBHOOK_URL, Discord activity notifications disabled');
    return () => {};
  }
  const place = plain(block) || 'the block';
  const queue: string[] = [];
  let sending = false;
  let closed = false;
  async function send(): Promise<void> {
    if (sending) return;
    sending = true;
    while (!closed && queue.length) {
      const body = JSON.stringify({ content: queue.shift(), allowed_mentions: { parse: [] }, flags: 4 });
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          const response = await post(url, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
            redirect: 'error', signal: AbortSignal.timeout(5000),
          });
          await response.body?.cancel();
          if (response.ok) break;
          if (response.status !== 429 || attempt || closed) throw new Error();
          const seconds = Math.max(1, Math.min(60, Number(response.headers.get('retry-after')) || 5));
          await new Promise<void>(resolve => setTimeout(resolve, seconds * 1000).unref());
          if (closed) break;
        }
      } catch {
        // Errors from fetch can contain the webhook token.
        warn('Discord activity notification failed');
      }
    }
    sending = false;
  }

  let box: BoxOfGround | undefined;
  const admitted = new Set<string>();
  const linked = new Map<string, { identity: string; name?: string; inside: boolean }>();
  const visits = new Map<string, Visit>();
  let count = 0;

  function leave(peer: string): void {
    const person = linked.get(peer);
    if (!person?.inside) return;
    person.inside = false;
    person.name = undefined;
    const visit = visits.get(person.identity);
    if (visit?.peers.delete(peer) && visit.peers.size === 0) visit.gone = now();
  }

  const off = [
    network.on('blockLive', ([x, z, width, depth, height]) => { box = [x, z, width, depth, height]; }),
    network.on('visitorJoined', peer => {
      // A node can admit someone before the other node has answered the claim.
      box ??= network.hosting()?.box;
      admitted.add(peer);
    }),
    network.on('visitorLeft', peer => { leave(peer); admitted.delete(peer); }),
    network.on('peerJoined', (peer, identity) => { linked.set(peer, { identity, inside: false }); }),
    network.on('peerLeft', peer => { leave(peer); linked.delete(peer); }),
    network.on('peerAbout', (peer, bytes) => {
      const person = linked.get(peer);
      if (!person || !admitted.has(peer)) return;
      const record = readStatement(bytes, person.identity);
      person.name = record && label(record.event.pubkey, plain(record.name));
      const visit = visits.get(person.identity);
      if (visit && person.inside) visit.name = person.name;
    }),
    network.on('peerPose', (peer, pose) => {
      const person = linked.get(peer);
      if (!person || !admitted.has(peer) || !box || pose.length !== POSE.LENGTH) return;
      if (!standsInside(pose, box, person.inside)) return leave(peer);
      if (person.inside) return;
      let visit = visits.get(person.identity);
      if (!visit) {
        if (visits.size >= 4096) return;
        visit = { since: now(), peers: new Set(), announced: false };
        visits.set(person.identity, visit);
      }
      person.inside = true;
      visit.peers.add(peer);
      visit.name = person.name;
      visit.gone = undefined;
    }),
  ];
  const timer = setInterval(() => {
    const time = now();
    for (const [identity, visit] of visits) {
      const who = visit.name || 'Guest #' + identity.slice(0, 4);
      let line: string;
      if (!visit.announced && time >= visit.since + JOIN_MS) {
        visit.announced = true;
        count++;
        line = '🟢 **' + who + '** entered ' + place;
      } else if (visit.gone !== undefined && time >= visit.gone + GRACE_MS) {
        visits.delete(identity);
        count--;
        line = '🔴 **' + who + '** left ' + place + ' after ' + duration(Math.floor((visit.gone - visit.since) / 1000));
      } else continue;
      if (queue.length < 128) queue.push(line + ' · ' + count + ' inside');
    }
    void send();
  }, 1000);
  return () => {
    closed = true;
    clearInterval(timer);
    for (const remove of off) remove();
  };
}

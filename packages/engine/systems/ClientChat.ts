// Writing to the people around: what the person writes goes to everybody they are joined with, straight and through no
// node, and is shown to those who see what they see (`PeerReliable::Say` in shared/proto). So whoever is on the street
// reads what is said on the street, and whoever is in a block what is said in there, and a wall is between the two.
//
// A line is shown in the list of what was said (../ui/ChatBox) and over the head of who said it, in place of their name,
// for a few seconds. It is text and nothing else. Whoever is muted (`ClientVoice.setMuted`) is not shown at all.

import { System } from './System';

/** The longest line, in characters (UTF-16 units): three bytes each at most, within the protocol's 1,000. */
export const LINE_LENGTH = 280;
/** How many lines are kept. */
const KEPT = 100;

export interface Line {
  /** Who said it, by peer: `local` for the person at this page. */
  peer: string;
  /** Their identity, which gives their colour. */
  identity: string;
  /** How they are written when it was said. */
  who: string;
  /** Their account and what it calls itself, if they were signed in: to follow them by, after they have gone too. */
  pubkey?: string;
  name?: string;
  text: string;
  /** When it was said, in the milliseconds of `performance.now`. */
  at: number;
}

export interface ChatEvents {
  /** Somebody said something, or the person at this page did. */
  said: [line: Line];
}

/** What may not be shown of a line: controls, and the marks that turn text round. Newlines become spaces. */
const UNSHOWN = /[\p{Cc}‎‏‪-‮⁦-⁩]/gu;

export function cleanLine(text: string): string {
  return text.replace(/[\r\n\t]+/g, ' ').replace(UNSHOWN, '').trim().slice(0, LINE_LENGTH);
}

export class ClientChat extends System<ChatEvents> {
  readonly lines: Line[] = [];

  start(): void {
    this.world.network.on('peerSaid', (peer, text) => {
      const { entities, voice, account } = this.world;
      const person = entities.people.get(peer);
      const cleaned = cleanLine(text);
      if (!person || !cleaned || voice?.isMuted(peer)) return;
      const known = account.known(peer);
      this.#add({ peer, identity: person.identity, who: account.shownName(peer), pubkey: known?.pubkey, name: known?.name, text: cleaned, at: performance.now() });
    });
  }

  /** Writes a line to the people around. The answer says whether it went, or why not in words for the person. */
  say(text: string): { sent: boolean; why?: string } {
    const cleaned = cleanLine(text);
    if (!cleaned) return { sent: false };
    const answer = this.world.network.say(cleaned);
    if (answer === 'too-fast') return { sent: false, why: 'Wait a moment before writing more.' };
    if (answer !== 'sent') return { sent: false, why: 'Not connected yet.' };
    const { account, network } = this.world;
    const me = account.me;
    this.#add({ peer: 'local', identity: network.identity ?? '', who: account.shownName('local'), pubkey: me?.pubkey, name: me?.name, text: cleaned, at: performance.now() });
    return { sent: true };
  }

  #add(line: Line): void {
    this.lines.push(line);
    if (this.lines.length > KEPT) this.lines.shift();
    this.emit('said', line);
  }
}

declare module '../World' {
  interface Systems {
    chat: ClientChat;
  }
}

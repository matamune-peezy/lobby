// The tablet's People tab: signing in and out (../systems/ClientAccount), the people nearby, those the person follows and
// those who follow them (../systems/ClientFollows), and going to a friend. What each does is the systems'.

import type { World } from '../World';
import { identityTint } from '../extras/world/tint';
import { label, npub } from '../extras/nostr/nostr';
import { CELL_SIZE } from '../extras/world/grid';
import type { AccountState } from '../systems/ClientAccount';
import type { Person } from '../systems/ClientFollows';

const get = (id: string) => document.getElementById(id)!;
const button = (id: string) => get(id) as HTMLButtonElement;
const field = (id: string) => get(id) as HTMLInputElement;
const tint = (identity: string) => '#' + identityTint(identity).toString(16).padStart(6, '0');

/** One row of a list: a dot, a name over a line of words, and buttons, each with a key that keeps its focus across redraws. */
interface Row {
  key: string;
  colour?: string;
  name: string;
  note?: string;
  friend?: boolean;
  actions: { key: string; text: string; label: string; does: () => void; disabled?: boolean }[];
}

export class PeoplePanel {
  readonly #section = get('people');
  readonly #said = get('account-said');
  readonly #off: (() => void)[] = [];

  constructor(readonly world: World, readonly close: () => void) {
    const { account, follows, network } = world;
    this.#off.push(
      account.on('changed', (state) => this.#state(state)),
      account.on('known', () => this.draw()),
      follows.on('changed', () => this.draw()),
      network.on('peerJoined', () => this.draw()),
      network.on('peerLeft', () => this.draw()),
    );
    const named = () => {
      const name = field('new-name').value.trim();
      if (!name) {
        this.#say('Choose a name first.', true);
        field('new-name').focus();
      }
      return name;
    };
    button('create-passkey').onclick = () => {
      const name = named();
      if (name) void account.createWithPasskey(name);
    };
    button('signin-passkey').onclick = () => void account.signInWithPasskey();
    button('other-ways').onclick = () => {
      const open = get('ways').hidden;
      get('ways').hidden = !open;
      button('other-ways').setAttribute('aria-expanded', String(open));
    };
    button('signin-extension').onclick = () => void account.signInWithExtension();
    button('create-key').onclick = async () => {
      const name = named();
      if (!name) return;
      await account.createWithKey(name);
      if (account.me) this.#showKey('Save this key now: it is the only way back into this account.');
    };
    button('signin-key').onclick = async () => {
      const text = field('paste-key').value;
      field('paste-key').value = '';
      if (!(await account.signInWithKey(text))) this.#say('That is not a secret key. It begins with nsec1.', true);
    };
    button('rename').onclick = () => this.#renaming(true);
    button('rename-cancel').onclick = () => this.#renaming(false);
    button('rename-save').onclick = async () => {
      await account.rename(field('rename-input').value);
      this.#renaming(false);
    };
    field('rename-input').onkeydown = (event) => {
      if (event.key === 'Enter') button('rename-save').click();
    };
    button('show-key').onclick = () => this.#showKey();
    button('key-hide').onclick = () => {
      this.reset();
      this.#say('');
    };
    button('key-copy').onclick = async () => {
      try {
        await navigator.clipboard.writeText(field('key-text').value);
        this.#say('Copied.');
      } catch {
        field('key-text').select();
      }
    };
    button('sign-out').onclick = () => {
      this.reset();
      const way = account.me?.way;
      get('leaving-note').textContent = way === 'passkey'
        ? 'Sign out of this browser? Your passkey signs you in again.'
        : way === 'extension' ? 'Sign out of this browser? Your extension signs you in again.'
        : 'Sign out? Only your secret key brings you back: save it first.';
      get('leaving').hidden = false;
      button('leave-cancel').focus();
    };
    button('leave-cancel').onclick = () => this.reset();
    button('leave-confirm').onclick = () => {
      this.reset();
      void account.signOut();
    };
    button('findable').onclick = () => {
      follows.findable = !follows.findable;
    };
    this.#state(account.state);
  }

  /** Puts away what was opened: the key above all, which is not to stay on the screen. */
  reset(): void {
    for (const id of ['renaming', 'key-shown', 'leaving']) get(id).hidden = true;
    field('key-text').value = '';
  }

  #say(text: string, wrong = false): void {
    this.#said.textContent = text;
    this.#said.classList.toggle('wrong', wrong);
  }

  #showKey(note?: string): void {
    const key = this.world.account.secretKey();
    this.reset();
    if (!key) return this.#say('Your extension keeps your key.');
    field('key-text').value = key;
    get('key-shown').hidden = false;
    if (note) this.#say(note, true);
    field('key-text').focus();
    field('key-text').select();
  }

  #renaming(on: boolean): void {
    this.reset();
    get('renaming').hidden = !on;
    if (!on) return;
    field('rename-input').value = this.world.account.me?.name ?? '';
    field('rename-input').focus();
  }

  #state(state: AccountState): void {
    const inside = state.state === 'in';
    get('signed-out').hidden = inside;
    get('signed-in').hidden = !inside;
    get('follow-lists').hidden = !inside;
    for (const id of ['create-passkey', 'signin-passkey', 'signin-extension', 'create-key', 'signin-key']) {
      button(id).disabled = state.state === 'busy';
    }
    if (state.state === 'busy') this.#say(state.doing);
    else if (state.state === 'again') {
      this.#say('Your passkey is made. Press "Sign in with passkey" to use it.');
      button('signin-passkey').focus();
    } else if (state.state === 'out') this.#say(state.error ?? '', !!state.error);
    else {
      const { me } = state;
      this.#say(me.name ? '' : 'Choose a name, so people know what to call you.');
      if (!me.name && get('renaming').hidden && this.#section.contains(document.activeElement)) this.#renaming(true);
      get('me-label').textContent = label(me.pubkey, me.name);
      (get('me-dot') as HTMLElement).style.background = tint(this.world.network.identity ?? '00');
      get('me-how').textContent = (me.way === 'passkey' ? 'Signed in with a passkey' : me.way === 'extension' ? 'Signed in with your Nostr extension' : 'Signed in with a key')
        + ' · ' + npub(me.pubkey).slice(0, 16) + '…';
      button('show-key').hidden = me.way === 'extension';
      if (!this.world.account.relayCount) this.#say('This world keeps no records on relays: follows stay in this browser.');
    }
    this.draw();
  }

  /** Draws the lists again, if they can be seen: the tablet calls it when it opens. */
  draw(): void {
    if (this.#section.hidden) return;
    const { account, follows, voice, entities } = this.world;
    const signedIn = !!account.me;
    const findable = follows.findable;
    button('findable').textContent = findable ? 'On' : 'Off';
    button('findable').setAttribute('aria-pressed', String(findable));

    const nearby: Row[] = follows.nearby().map(({ peer, known }) => {
      const person = entities.people.get(peer)!;
      const muted = !!voice?.isMuted(peer);
      const following = !!known && follows.isFollowing(known.pubkey);
      const actions: Row['actions'] = [];
      if (signedIn && known) {
        actions.push({ key: 'follow', text: following ? 'Unfollow' : 'Follow', label: (following ? 'Unfollow ' : 'Follow ') + account.label(peer),
          does: () => void follows.follow(known.pubkey, !following) });
      }
      actions.push({ key: 'mute', text: muted ? 'Unmute' : 'Mute', label: (muted ? 'Unmute ' : 'Mute ') + account.label(peer),
        does: () => {
          voice?.setMuted(peer, !muted);
          this.draw();
        } });
      const note = !known ? 'Guest: can be followed once they sign in' : signedIn ? undefined : 'Sign in above to follow';
      return { key: peer, colour: tint(person.identity), name: (following ? '★ ' : '') + account.label(peer), note, actions };
    });
    this.#list('nearby-list', nearby, 'Nobody is near you.');

    if (!signedIn) return;
    const people = follows.people();
    const me = entities.player.body.position;
    const row = (person: Person): Row => {
      const name = label(person.pubkey, person.name);
      const actions: Row['actions'] = [];
      const friend = person.friend;
      let note = person.following && person.follower ? 'You follow each other' : person.follower ? 'Follows you' : '';
      if (friend) {
        const [x, z] = [(friend.cell.x + 0.5) * CELL_SIZE, (friend.cell.z + 0.5) * CELL_SIZE];
        const away = Math.hypot(x - me.x, z - me.z);
        note = entities.people.has(friend.peer) ? 'Here, near you' : `About ${Math.max(50, Math.round(away / 50) * 50)} m away`;
        actions.push({ key: 'go', text: 'Go', label: 'Go to ' + name, does: () => this.#go(person.pubkey, name) });
      }
      actions.push(person.following
        ? { key: 'follow', text: 'Unfollow', label: 'Unfollow ' + name, does: () => void follows.follow(person.pubkey, false) }
        : { key: 'follow', text: 'Follow back', label: 'Follow ' + name, does: () => void follows.follow(person.pubkey, true) });
      const identity = friend ? entities.people.get(friend.peer)?.identity : undefined;
      return { key: person.pubkey, colour: identity && tint(identity), name: (person.following ? '★ ' : '') + name, note, friend: !!friend, actions };
    };
    this.#list('following-list', people.filter((person) => person.following).map(row), 'Follow people nearby to find them again later.');
    this.#list('followers-list', people.filter((person) => person.follower && !person.following).map(row), 'Nobody else follows you yet.');
  }

  #go(pubkey: string, name: string): void {
    const place = this.world.follows.placeOf(pubkey);
    if (!place) return this.#say(`${name} is not where you can go now.`, true);
    if (!this.world.entities.player.goTo(place.x, place.z, place.yaw)) return this.#say('A block is steering you.', true);
    this.close();
  }

  /** Writes a list, keeping the button that had the focus. */
  #list(id: string, rows: Row[], empty: string): void {
    const list = get(id);
    const focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.focus : undefined;
    const items = rows.map((row) => {
      const item = document.createElement('li');
      const dot = document.createElement('i');
      dot.style.background = row.colour ?? '#5b6474';
      const text = document.createElement('span');
      const name = document.createElement('bdi');
      name.textContent = row.name;
      text.append(name);
      if (row.note) {
        const note = document.createElement('small');
        note.textContent = row.note;
        if (row.friend) note.className = 'friend';
        text.append(note);
      }
      item.append(dot, text);
      for (const action of row.actions) {
        const press = document.createElement('button');
        press.textContent = action.text;
        press.setAttribute('aria-label', action.label);
        press.dataset.focus = `${row.key}/${action.key}`;
        press.disabled = !!action.disabled;
        press.onclick = action.does;
        item.append(press);
      }
      return item;
    });
    if (!items.length) {
      const none = document.createElement('li');
      none.className = 'none';
      none.textContent = empty;
      items.push(none);
    }
    list.replaceChildren(...items);
    if (focused) list.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)?.focus();
  }

  destroy(): void {
    for (const off of this.#off) off();
  }
}

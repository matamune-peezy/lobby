// A program's access to the selected extension ends on leave, replacement or disposal.
// The provider itself belongs to the page's origin and may still remember the account.
import type { SandboxedProgram } from '../sandbox/program';
import type { WalletRequest } from '../sandbox/wire';
import type { WalletVisit } from '../extras/program/WalletVisit';
import { System } from './System';

declare module '../World' {
  interface Systems { wallet: ClientWallet }
}

export class ClientWallet extends System {
  #current?: { program: SandboxedProgram; stop: AbortController; visit: Promise<WalletVisit> };
  #pressed = -Infinity;
  #input = (event: Event) => {
    if (!event.isTrusted || document.querySelector('dialog[open]')) return;
    if (event instanceof KeyboardEvent && (event.repeat || event.target !== document.body)) return;
    if (event instanceof PointerEvent && (event.button !== 0 || event.target !== this.world.graphics.renderer.domElement)) return;
    if (this.world.interiors.drawn) this.#pressed = performance.now();
  };

  start(): void {
    window.addEventListener('pointerdown', this.#input, true);
    window.addEventListener('keydown', this.#input, true);
  }

  ask(program: SandboxedProgram, host: string, owner: string, request: WalletRequest): void {
    if (this.world.interiors.drawn !== host) return;
    if (this.#current?.program !== program) {
      this.#current?.stop.abort();
      const stop = new AbortController();
      const visit = import('../extras/program/WalletVisit').then(({ WalletVisit }) =>
        new WalletVisit(owner, stop.signal, (reply) => program.net(reply), (open) => this.world.controls.setTablet(open)));
      this.#current = { program, stop, visit };
    }
    const { visit, stop } = this.#current;
    const pressed = performance.now() - this.#pressed < 4000;
    if (['connect', 'send', 'switch', 'hlConnect', 'hlTrade'].includes(request.op)) this.#pressed = -Infinity;
    void visit.then((v) => v.ask(request, pressed)).catch(() => {
      if (!stop.signal.aborted) program.net({ t: 'walletResult', id: request.id, address: '', chainId: 0, error: 'Wallet unavailable.', result: '' });
    });
  }

  leave(program: SandboxedProgram): void {
    if (this.#current?.program !== program) return;
    this.#pressed = -Infinity;
    this.#current.stop.abort();
    this.#current = undefined;
  }

  destroy(): void {
    window.removeEventListener('pointerdown', this.#input, true);
    window.removeEventListener('keydown', this.#input, true);
    this.#current?.stop.abort();
  }
}

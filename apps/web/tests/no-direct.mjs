// A page that can make no direct connection, as behind a router that lets nothing through, for the browser
// suites that follow the relay: each hands `noDirect` to `page.addInitScript` after its own scripts. Every peer
// connection the page then tries to make fails as it is made, so that every link it has goes through a node.
// Only a test can do this to a page: nothing in the page's address or in the page itself does.

/** Runs in the page before its own scripts. `window.__refused` counts the connections it was refused. */
export function noDirect() {
  if (window !== window.top) return;
  window.__refused = 0;
  window.RTCPeerConnection = class {
    constructor() {
      window.__refused += 1;
      throw new Error('this page makes no direct connection');
    }
  };
}

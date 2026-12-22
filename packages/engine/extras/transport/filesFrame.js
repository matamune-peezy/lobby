// The one script of the frame that fetches blocks' files over HTTPS for the page (./FileDownloads.ts).
//
// The page may connect to the world's own servers and to nothing else (deploy/page-policy.mjs), and a block's
// files come from wherever its host is. So they are fetched here: in a file of its own, /files.html, which the page's
// build makes of this text and allows it by its hash (apps/web/vite.config.ts), with a policy that lets it connect
// over HTTPS and do nothing else. The frame has no origin, so no storage, no cookies and nothing of the page's.
// It is handed an address and gives back bytes, which the page checks against the file's name.
//
// A page that was loaded before a deploy loads the file that is served after it, so what goes between this script
// and ./FileDownloads.ts is never changed, only added to:
//
//   up    'ready', once
//   down  { t: 'get', id, url, length }   fetch this; a file longer than `length` is not the file
//   down  { t: 'leave', id }              nobody waits for it any more, and nothing more is said of it
//   up    { t: 'some', id, bytes }        so many bytes have come, now and then
//   up    { t: 'whole', id, buffer }      all `length` bytes, moved and not copied
//   up    { t: 'none', id }               it could not be had
(() => {
  'use strict';
  if (self.origin !== 'null' || parent === self) return;
  const page = parent;
  /** How often the page is told how much of a file has come, in milliseconds. */
  const EVERY_MS = 100;
  const open = new Map();

  async function get({ id, url, length }) {
    const controller = new AbortController();
    open.set(id, controller);
    try {
      const answer = await fetch(url, {
        // No Referer, no cookies, no other address than the one that was named, and no second copy: the page keeps files itself.
        mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store', signal: controller.signal,
      });
      if (answer.status !== 200 || !answer.body) throw new Error();
      const bytes = new Uint8Array(length);
      let held = 0;
      let saidAt = -Infinity;
      const reader = answer.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        // Throws for more than fits.
        bytes.set(value, held);
        held += value.length;
        const now = performance.now();
        if (now - saidAt >= EVERY_MS && held < length) {
          saidAt = now;
          page.postMessage({ t: 'some', id, bytes: held }, '*');
        }
      }
      if (held !== length) throw new Error();
      if (open.delete(id)) page.postMessage({ t: 'whole', id, buffer: bytes.buffer }, '*', [bytes.buffer]);
    } catch {
      controller.abort();
      if (open.delete(id)) page.postMessage({ t: 'none', id }, '*');
    }
  }

  addEventListener('message', ({ source, data }) => {
    if (source !== page) return;
    if (data.t === 'get') void get(data);
    if (data.t === 'leave') {
      const controller = open.get(data.id);
      open.delete(data.id);
      controller?.abort();
    }
  });
  page.postMessage('ready', '*');
})();

// The one script of the sandboxed frame a block's program runs in.
//
// The frame is a file of its own, /sandbox.html, which the page's build makes of this text and allows it
// by its hash (apps/web/vite.config.ts), and which its server sends with a policy of its own
// (deploy/page-policy.mjs): so the frame does not take over the page's policy, and the page's needs none
// of what a program needs. The worker's script comes after, as the first message of the page: a Blob,
// which crosses as a handle and is read by the worker's own thread. Written into the document, its
// megabytes were parsed again on the page's thread for every frame, which held a frame of the page some
// 70 ms. The frame has no origin, and its policy (default-src 'none') allows no connection of any kind;
// the worker it starts from a blob: URL takes that policy over. That policy is the wall: nothing in here is.
//
// A page that was loaded before a deploy loads the file that is served after it, so what goes between
// this script and ../sandboxes.ts below is never changed, only added to, with care.
//
// It does nothing in a document that has an origin: one opened by itself, or framed by a page without the
// sandbox attribute where the server forgot the policy's `sandbox`. A worker of the page's origin would
// reach its storage.
//
// No content code ever runs in this document. That matters: from a frame's DOCUMENT a navigation and
// WebRTC do reach the network whatever the policy says, and the document shares the page's thread.
// From its worker nothing reaches out.
//
// The script starts the worker and passes on the few messages of the start and the end:
//
//   down  the worker's script, a Blob: the first message from the page, and nothing before it
//   up    the worker's first message (its 'ready'), as it is
//   down  whatever the page posts, with its ports moved: { t: 'port' } and its MessagePort, later 'stop'
//   up    the worker's next message once the page has said 'stop' (its 'stopped'), as it is
//
// It reads nothing a worker posts. Everything else the worker says goes over the port, which ends in
// the page's gate and never on the page's thread. A worker that posts here when nothing is owed has
// broken the protocol: the page is told so with a word of this script's own ('early'), the message
// itself is never touched, and nothing more is heard, so a flood of them costs the page one message.
(() => {
  'use strict';
  if (self.origin !== 'null' || parent === self) return;
  const page = parent;
  /** The worker, once the page has sent its script. */
  let worker = null;
  /** How many messages the worker may still post here: its 'ready' now, its 'stopped' once the page said 'stop'. */
  let owed = 1;
  let said = 0;
  const heard = (event) => {
    if (owed === 0) {
      worker.removeEventListener('message', heard);
      page.postMessage('early', '*');
      return;
    }
    owed -= 1;
    said += 1;
    if (said === 2) worker.removeEventListener('message', heard);
    page.postMessage(event.data, '*');
  };
  addEventListener('message', (event) => {
    if (event.source !== page) return;
    if (worker === null) {
      if (!(event.data instanceof Blob)) return;
      // A classic worker: a module worker from a blob: URL does not start inside a sandboxed frame in
      // Chromium. The URL is never revoked, since WebKit takes the worker's origin away if it is.
      worker = new Worker(URL.createObjectURL(event.data));
      worker.addEventListener('message', heard);
      return;
    }
    if (event.data === 'stop' && said === 1) owed = 1;
    worker.postMessage(event.data, [...event.ports]);
  });
})();

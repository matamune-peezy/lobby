// Blocks' files over HTTPS, for a page: what `WorldOptions.downloads` is there (`BlobDownloads` in ../../systems/Network).
//
// A host that has an address of its own serves its files there too, which is many times as fast as its link for
// whoever is far away. The state machine decides what is fetched that way, checks every byte against the file's name and
// goes back to the link when it does not work (packages/network/content); this only fetches.
//
// The fetching is done in a hidden frame with no origin (./filesFrame.js says why), which is made at the first
// file and kept. Only the host of a block the person stands at names an address, and only one the page is linked to
// directly, so an address learns nothing of the person that its host does not know.

import type { BlobDownloads, DownloadHears } from '../../systems/Network';

/** Where the frame's document is: a file beside the page, made of ./filesFrame.js by the page's build and its dev server. */
export const FILES_FRAME_PATH = '/files.html';
/**
 * How many files are fetched at once. Each waits a whole way there and back, so a block of many small ones needs many
 * at a time. A server that takes only a few connections has the browser queue the rest.
 */
const AT_ONCE = 64;
/** How long the frame has to load, in milliseconds. It is less than the state machine waits for a first byte. */
const FRAME_MS = 3_000;
/**
 * An address that brought nothing in this time does not work, in milliseconds, and is not tried again for `AGAIN_MS`:
 * whoever cannot reach it would lose the wait at every visit. One that fails at once costs nobody anything.
 */
const DEAD_MS = 3_000;
const AGAIN_MS = 10 * 60_000;

/** One file asked for and not ended. */
interface Job {
  host: string;
  address: string;
  blob: string;
  length: number;
  hears: DownloadHears;
  askedAt: number;
  sent: boolean;
}

/** An address as files are fetched from it, or `undefined` for one that is none. */
export function filesAddress(text: string): string | undefined {
  if (!URL.canParse(text)) return undefined;
  const { protocol, username, password, search, hash, origin, pathname } = new URL(text);
  if (protocol !== 'https:' || username || password || search || hash) return undefined;
  return origin + pathname.replace(/\/+$/, '');
}

export function createFileDownloads(): BlobDownloads {
  /** What was asked for and has not ended, in order, by the number the frame knows it by. */
  const jobs = new Map<number, Job>();
  let lastId = 0;
  let sent = 0;
  /** When something last came from each address, and when one that did not work may be tried again. */
  const cameAt = new Map<string, number>();
  const again = new Map<string, number>();
  let frame: HTMLIFrameElement | undefined;
  /** `broken`: the frame did not load, and nothing is fetched for as long as the page is open. */
  let state: 'none' | 'loading' | 'ready' | 'broken' = 'none';

  const post = (message: object): void => frame?.contentWindow?.postMessage(message, '*');

  /** A file did not come. Notes that its address does not work if it was asked for long enough and nothing came from there since. */
  function missed({ address, askedAt }: Job): void {
    const now = performance.now();
    if (now - askedAt >= DEAD_MS && (cameAt.get(address) ?? 0) < askedAt) again.set(address, now + AGAIN_MS);
  }

  function start(): void {
    state = 'loading';
    addEventListener('message', heard);
    frame = document.createElement('iframe');
    // Never allow-same-origin: without it the frame has an origin of its own that nothing else has.
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.hidden = true;
    frame.src = FILES_FRAME_PATH;
    document.body.append(frame);
    setTimeout(() => {
      if (state !== 'loading') return;
      state = 'broken';
      frame?.remove();
      removeEventListener('message', heard);
      for (const id of [...jobs.keys()]) end(id);
    }, FRAME_MS);
  }

  function heard({ source, data }: MessageEvent): void {
    if (!frame || source !== frame.contentWindow) return;
    if (data === 'ready') {
      state = 'ready';
      return next();
    }
    const job = jobs.get(data?.id);
    if (!job) return;
    if (data.t === 'some' && Number.isInteger(data.bytes)) {
      cameAt.set(job.address, performance.now());
      job.hears.some(job.blob, data.bytes);
    } else if (data.t === 'whole' && data.buffer instanceof ArrayBuffer) {
      cameAt.set(job.address, performance.now());
      end(data.id, new Uint8Array(data.buffer));
    } else if (data.t === 'none') {
      missed(job);
      end(data.id);
    }
  }

  /** Ends one file and says what came of it. */
  function end(id: number, bytes?: Uint8Array): void {
    const job = jobs.get(id);
    if (!job) return;
    jobs.delete(id);
    if (job.sent) sent -= 1;
    job.hears.done(job.blob, bytes);
    next();
  }

  /** Has the frame fetch as many of the files that wait as it may. */
  function next(): void {
    if (state !== 'ready') return;
    for (const [id, job] of jobs) {
      if (sent >= AT_ONCE) return;
      if (job.sent) continue;
      job.sent = true;
      sent += 1;
      post({ t: 'get', id, url: `${job.address}/${job.blob}`, length: job.length });
    }
  }

  return {
    get(host, text, blobs, hears) {
      const address = filesAddress(text);
      const now = performance.now();
      if (!address || state === 'broken' || now < (again.get(address) ?? 0)) {
        // Never at once: this is called while the state machine's outputs are carried out.
        return queueMicrotask(() => blobs.forEach(({ blob }) => hears.done(blob)));
      }
      for (const { blob, length } of blobs) jobs.set(++lastId, { host, address, blob, length, hears, askedAt: now, sent: false });
      if (state === 'none') start();
      next();
    },
    leave(host) {
      for (const [id, job] of [...jobs]) {
        if (host !== undefined && job.host !== host) continue;
        jobs.delete(id);
        if (!job.sent) continue;
        sent -= 1;
        post({ t: 'leave', id });
        missed(job);
      }
      next();
    },
  };
}

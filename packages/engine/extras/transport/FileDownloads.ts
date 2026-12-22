// Blocks' files over HTTPS, for a page: what `WorldOptions.downloads` is there (`BlobDownloads` in ../../systems/Network).
//
// A host that has an address of its own serves its files there too, which is many times as fast as its link for
// whoever is far away. The state machine decides what is fetched that way, checks every byte against the file's name and
// goes back to the link when it does not work (packages/network/content); this only fetches.
//
// The fetching is done in the frame that may connect to any host (./FilesFrame).

import type { BlobDownloads, DownloadHears } from '../../systems/Network';
import { createFilesFrame, hostAddress } from './FilesFrame';
import type { FrameSaid } from './FilesFrame';

/**
 * How many files are fetched at once. Each waits a whole way there and back, so a block of many small ones needs many
 * at a time. A server that takes only a few connections has the browser queue the rest.
 */
const AT_ONCE = 64;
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

export function createFileDownloads(frame = createFilesFrame()): BlobDownloads {
  /** What was asked for and has not ended, in order, by the number the frame knows it by. */
  const jobs = new Map<number, Job>();
  let sent = 0;
  /** When something last came from each address, and when one that did not work may be tried again. */
  const cameAt = new Map<string, number>();
  const again = new Map<string, number>();

  /** A file did not come. Notes that its address does not work if it was asked for long enough and nothing came from there since. */
  function missed({ address, askedAt }: Job): void {
    const now = performance.now();
    if (now - askedAt >= DEAD_MS && (cameAt.get(address) ?? 0) < askedAt) again.set(address, now + AGAIN_MS);
  }

  function heard(id: number, said: FrameSaid | undefined): void {
    const job = jobs.get(id);
    if (!job) return;
    if (!said) {
      end(id);
    } else if (said.t === 'some' && Number.isInteger(said.bytes)) {
      cameAt.set(job.address, performance.now());
      job.hears.some(job.blob, said.bytes as number);
    } else if (said.t === 'whole' && said.buffer instanceof ArrayBuffer) {
      cameAt.set(job.address, performance.now());
      end(id, new Uint8Array(said.buffer));
    } else if (said.t === 'none') {
      missed(job);
      end(id);
    }
  }

  /** Takes one file off the list. */
  function drop(id: number, job: Job): void {
    jobs.delete(id);
    frame.forget(id);
    if (job.sent) sent -= 1;
  }

  /** Ends one file and says what came of it. */
  function end(id: number, bytes?: Uint8Array): void {
    const job = jobs.get(id)!;
    drop(id, job);
    job.hears.done(job.blob, bytes);
    next();
  }

  /** Has the frame fetch as many of the files that wait as it may. */
  function next(): void {
    for (const [id, job] of jobs) {
      if (sent >= AT_ONCE) return;
      if (job.sent) continue;
      job.sent = true;
      sent += 1;
      frame.post({ t: 'get', id, url: `${job.address}/${job.blob}`, length: job.length });
    }
  }

  return {
    get(host, text, blobs, hears) {
      const address = hostAddress(text);
      const now = performance.now();
      if (!address || frame.broken || now < (again.get(address) ?? 0)) {
        // Never at once: this is called while the state machine's outputs are carried out.
        return queueMicrotask(() => blobs.forEach(({ blob }) => hears.done(blob)));
      }
      for (const { blob, length } of blobs) {
        const id: number = frame.hear((said) => heard(id, said));
        jobs.set(id, { host, address, blob, length, hears, askedAt: now, sent: false });
      }
      next();
    },
    leave(host) {
      for (const [id, job] of [...jobs]) {
        if (host !== undefined && job.host !== host) continue;
        drop(id, job);
        if (!job.sent) continue;
        frame.post({ t: 'leave', id });
        missed(job);
      }
      next();
    },
  };
}

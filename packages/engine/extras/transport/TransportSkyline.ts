// Tiles of previews over plain HTTP: how a transport does what the state machine asks with `fetch-skyline`
// (`Transport.fetchSkyline`, carried out by the network system). The state machine decides which tile to ask of
// which node, when and how often, and what of the answer counts; this only makes the request with the global
// `fetch`, which the browser and Node both have, and gives back what came. The endpoint is described in
// shared/proto beside `WatchSkyline`.

import type { NodeAddress } from './Transport';

/** What a node answered for a tile. */
export interface SkylineAnswer {
  /** The HTTP status: 200 with a tile, 304 for one that has not changed, anything else for none. */
  status: number;
  /** The `ETag` header, quotes and all, or null where there was none. */
  etag: string | null;
  /** The body, empty for a 304. */
  body: Uint8Array;
}

/**
 * The most bytes of a body that are read. A node sends at most 64 KiB (`SkylineTile` in shared/proto); this
 * leaves room and stops a node that sends without end.
 */
const BODY_LIMIT = 256 * 1024;

/**
 * The HTTP address of `path` on the node whose WebSocket address is `url`: `http://` for `ws://` and `https://`
 * for `wss://`, on the same host and port, under the same path. Undefined for an address that is neither.
 */
export function skylineUrl(url: string, path: string): string | undefined {
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    return undefined;
  }
  const scheme = address.protocol === 'ws:' ? 'http:' : address.protocol === 'wss:' ? 'https:' : undefined;
  if (!scheme) return undefined;
  const under = address.pathname.replace(/\/+$/, '');
  return `${scheme}//${address.host}${under}${path}`;
}

/**
 * Asks the node at `address` for `path` at the HTTP address of its WebSocket address (`skylineUrl`), sending
 * `If-None-Match: etag` if `etag` is not empty: `Transport.fetchSkyline` for the browser and for Node. It fails
 * for a node whose address is neither `ws://` nor `wss://`, and for a request that did not get an answer, was
 * aborted with `signal`, or whose body is longer than `BODY_LIMIT`; an answer with any status is an answer.
 */
export async function fetchTile(address: NodeAddress, path: string, etag: string, signal: AbortSignal): Promise<SkylineAnswer> {
  const url = skylineUrl(address.url, path);
  if (!url) throw new Error(`no HTTP address for the node at '${address.url}'`);
  const response = await fetch(url, { headers: etag ? { 'If-None-Match': etag } : {}, signal });
  return { status: response.status, etag: response.headers.get('ETag'), body: await bodyOf(response) };
}

/** The body of `response`, read up to `BODY_LIMIT` bytes; past that it fails. */
async function bodyOf(response: Response): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > BODY_LIMIT) {
      void reader.cancel();
      throw new Error(`a tile of more than ${BODY_LIMIT} bytes`);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.length;
  }
  return body;
}

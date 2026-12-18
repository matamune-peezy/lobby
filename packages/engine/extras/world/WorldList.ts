// The world's list of nodes: the rules a list is held to, and how whoever runs comes to a changed one.
//
// A list is the `nodes` of a world file, world.json at the top of the repository. The world's page has the
// same file beside it, and a program that goes by that list reads it there every two minutes, so that a change
// of it reaches everybody who runs. It says nothing of who wrote it: whoever has the page's address decides the
// list, as they decide what the page is. Any failure to read it leaves the list as it was.
//
// A world file may also hand rectangles of districts to some of its nodes, with rules of their own for the blocks
// there: its `areas` (shared/proto/src/world.rs says what an area is and every rule it keeps):
//
//     "areas": [{ "name": "harbour", "districts": [2, 0, 5, 3], "nodes": ["<64 hex digits>"],
//                 "rules": { "margin": 20, "gap": 30, "maxSide": 216 } }]
//
// The form of a file is checked here, and every other rule of its areas by the client's WebAssembly module
// (`world_error`), so that those rules are written once. A file that breaks any of them is refused whole.
//
// The page and a block's host both use this. It needs `fetch` and timers, and nothing else of either.

import type { NodeAddress } from '../transport/Transport';
// Named with its extension, since apps/host loads this file before it has Node resolve the engine's imports.
import { world_error } from '../../wasm/mv_client_web.js';

/** The most nodes a list holds. Every client connects to each of them. */
const MOST_NODES = 64;

/** The most bytes a published list may be, unpacked, and how long reading it may take in all, in milliseconds. */
const MOST_BYTES = 64 * 1024;
const READ_MS = 10_000;

/** How often a published list is read, in milliseconds, and by how much each wait is varied, as a part of itself, either way. */
const EVERY_MS = 120_000;
const JITTER = 1 / 8;

/**
 * How soon a list that has never been read yet is asked for again, in milliseconds, and twice as long after each
 * failure up to the usual wait. Who starts together with the page's server, or before it, has the list soon after.
 */
const FIRST_RETRY_MS = 5_000;

/** How many times a published list may lead elsewhere before it is given up. */
const MOST_REDIRECTS = 5;

/**
 * The form of a node's address: `ws://` or `wss://`, a host, which is a name, an IPv4 address (`ip`) or an IPv6 one
 * in brackets, then a port and a path if there are any. A name's last part begins with no digit. It is narrower
 * than what a browser makes an address of, and spelled out, because the node holds the same list to the same form
 * (apps/node/src/world.rs): a list that some take and others do not would be two lists.
 */
const ADDRESS = /^wss?:\/\/(?:(?:[\w-]+\.)*[a-zA-Z_-][\w-]*|(?<ip>\d+(?:\.\d+){3})|\[[\da-fA-F:.]+\])(?::\d{1,5})?(?:[/?][\w\-.~!$&'()*+,;=:@%/?]*)?$/;

/** How much of what is no address is said. It may come from a list that somebody else wrote, and be of any length. */
const SHOWN = 80;

/** Whether this is an address of that form, and its numbers are those of one. */
function isAddress(url: string): boolean {
  const form = ADDRESS.exec(url);
  if (!form || !URL.canParse(url)) return false;
  const ip = form.groups?.ip;
  return ip === undefined || new URL(url).hostname === ip;
}

/**
 * A node by its id and its address, which are held to their form: 64 hex digits, given back in lower case, and an
 * address of a WebSocket (`ADDRESS`). It throws what is wrong, in words that begin with `where`, which says what the two come from.
 */
export function nodeAddress(id: unknown, url: unknown, where: string): NodeAddress {
  if (typeof id !== 'string' || !/^[0-9a-fA-F]{64}$/.test(id)) throw new Error(`${where}: a node's name is 64 hex digits`);
  if (typeof url !== 'string' || !/^wss?:\/\//.test(url)) throw new Error(`${where}: a node's address starts with ws:// or wss://`);
  if (!isAddress(url)) throw new Error(`${where}: ${url.length > SHOWN ? `${url.slice(0, SHOWN)}…` : url} is not an address`);
  return { id: id.toLowerCase(), url };
}

/** These nodes as a world's list. It throws, like `nodeAddress`, for a node that comes twice and for more nodes than a list holds. */
export function nodeList(nodes: NodeAddress[], where: string): NodeAddress[] {
  if (nodes.length > MOST_NODES) throw new Error(`${where}: ${nodes.length} nodes, and a list holds at most ${MOST_NODES}`);
  const ids = nodes.map(({ id }) => id);
  const twice = ids.find((id, index) => ids.indexOf(id) < index);
  if (twice !== undefined) throw new Error(`${where}: the node ${twice} is given twice`);
  return nodes;
}

/** The rules of the blocks in an area, in whole metres: see `GroundRules` in shared/proto/src/world.rs. */
export interface AreaRules {
  /** How far a block keeps from every edge of its district: half the avenue on that side. */
  margin: number;
  /** The least ground between two blocks of the same district: a lane. */
  gap: number;
  /** The longest a block may be along x or along z. */
  maxSide: number;
}

/** An area of a world file: a rectangle of districts, the nodes that arbitrate it and the rules of its blocks. */
export interface Area {
  /** What the file calls it: 1 to 32 of a to z, 0 to 9 and -. */
  name: string;
  /** The district with the lowest x and z in it, then the one with the highest: both are in the area. */
  districts: [x0: number, z0: number, x1: number, z1: number];
  /** The ids of its nodes, 64 hex digits each, in lower case, each on the file's list of nodes. */
  nodes: string[];
  rules: AreaRules;
}

/** A world: its list of nodes and its areas, none if it has none. */
export interface WorldShape {
  nodes: NodeAddress[];
  areas: Area[];
}

/** The rules of open ground, and what an area's rules are where it leaves one out (`GroundRules::OPEN`). */
export const OPEN_MARGIN_M = 12;
export const OPEN_GAP_M = 10;
/** The side of a district, in metres (`mv_proto::DISTRICT_SIZE_M`). */
const DISTRICT_M = 256;

/** The members an area has, and those of its rules: nothing else is taken. */
const AREA_MEMBERS = ['name', 'districts', 'nodes', 'rules'];
const RULE_MEMBERS = ['margin', 'gap', 'maxSide'];

/** Whether this is a whole number that fits in so many bits, signed or not. */
const whole = (value: unknown, low: number, high: number): value is number => Number.isInteger(value) && (value as number) >= low && (value as number) <= high;

/**
 * The areas of a world file, as JSON has made it (`file`), held to their form alone: an array, absent if there are
 * none, of objects with exactly `name`, `districts`, `nodes` and, if it likes, `rules`. It throws what is wrong, in
 * words that begin with `where`. Whether the areas keep the rules of a world is `worldError`'s to say.
 */
export function readAreas(file: unknown, where = 'the list'): Area[] {
  const areas: unknown = (file as { areas?: unknown } | null)?.areas;
  if (areas === undefined) return [];
  if (!Array.isArray(areas)) throw new Error(`${where}: "areas" is a list`);
  return areas.map((area: unknown, index) => {
    const at = `${where}, area ${index + 1}`;
    if (typeof area !== 'object' || area === null || Array.isArray(area)) throw new Error(`${at} is not an object`);
    const unknown = Object.keys(area).find((key) => !AREA_MEMBERS.includes(key));
    if (unknown !== undefined) throw new Error(`${at} has "${unknown.slice(0, SHOWN)}", which an area does not have`);
    const { name, districts, nodes, rules = {} } = area as Record<string, unknown>;
    if (typeof name !== 'string') throw new Error(`${at}: "name" is a word`);
    if (!Array.isArray(districts) || districts.length !== 4 || !districts.every((number) => whole(number, -(2 ** 31), 2 ** 31 - 1))) {
      throw new Error(`${at}: "districts" is four whole numbers, x and z of the first district and of the last`);
    }
    if (!Array.isArray(nodes) || !nodes.every((id) => typeof id === 'string' && /^[0-9a-fA-F]{64}$/.test(id))) {
      throw new Error(`${at}: "nodes" is a list of node names, of 64 hex digits each`);
    }
    if (typeof rules !== 'object' || rules === null || Array.isArray(rules)) throw new Error(`${at}: "rules" is an object`);
    const strange = Object.keys(rules).find((key) => !RULE_MEMBERS.includes(key));
    if (strange !== undefined) throw new Error(`${at}: its rules have "${strange.slice(0, SHOWN)}", which rules do not have`);
    const { margin = OPEN_MARGIN_M, gap = OPEN_GAP_M, maxSide } = rules as Record<string, unknown>;
    for (const [key, value] of [['margin', margin], ['gap', gap], ['maxSide', maxSide]] as const) {
      if (value !== undefined && !whole(value, 0, 65_535)) throw new Error(`${at}: "${key}" is a whole number of metres`);
    }
    const room = Math.max(0, DISTRICT_M - 2 * (margin as number));
    return {
      name,
      districts: districts as Area['districts'],
      nodes: (nodes as string[]).map((id) => id.toLowerCase()),
      rules: { margin: margin as number, gap: gap as number, maxSide: (maxSide as number | undefined) ?? room },
    };
  });
}

/**
 * The areas as they cross into the client's WebAssembly module (packages/network/client-web): seven numbers for
 * each, `[x0, z0, x1, z1, margin, gap, maxSide]`, their names, the ids of all their nodes one area after the other,
 * and how many of those each area has.
 */
export function areaArgs(areas: readonly Area[]): [numbers: Int32Array, names: string[], nodes: string[], counts: Uint32Array] {
  const numbers = new Int32Array(areas.length * 7);
  areas.forEach(({ districts, rules }, index) => numbers.set([...districts, rules.margin, rules.gap, rules.maxSide], index * 7));
  return [numbers, areas.map(({ name }) => name), areas.flatMap(({ nodes }) => nodes), Uint32Array.from(areas, ({ nodes }) => nodes.length)];
}

/**
 * What rule of a world these nodes and areas break, in words that name the area, or `undefined` if they keep every
 * one. A world without areas keeps them all. Otherwise the client's WebAssembly module says it, which has to be
 * loaded by then: it throws if it is not.
 */
export function worldError(nodes: readonly string[], areas: readonly Area[]): string | undefined {
  if (areas.length === 0) return undefined;
  try {
    return world_error([...nodes], ...areaArgs(areas)) ?? undefined;
  } catch (error) {
    throw new Error(`the areas cannot be checked before the client's module is loaded (${messageOf(error)})`);
  }
}

/** Whether two worlds have the same areas, in the same order. */
export function sameAreas(one: readonly Area[], other: readonly Area[]): boolean {
  return one.length === other.length && one.every((area, index) => JSON.stringify(area) === JSON.stringify(other[index]));
}

/**
 * The world in the text of a world file: its nodes (`readNodes`) and its areas (`readAreas`), which keep every rule
 * of a world (`worldError`, for which the client's module has to be loaded if the file has areas). It throws, in
 * words that begin with `where`, for a file that breaks any rule: such a file is refused whole.
 */
export function readWorld(text: string, where = 'the list'): WorldShape {
  const nodes = readNodes(text, where);
  const areas = readAreas(JSON.parse(text), where);
  const wrong = worldError(nodes.map(({ id }) => id), areas);
  if (wrong !== undefined) throw new Error(`${where}: ${wrong}`);
  return { nodes, areas };
}

/** The list of nodes in the text of a world file. It throws, like `nodeAddress`, if there is none in order, and for an empty one. */
export function readNodes(text: string, where = 'the list'): NodeAddress[] {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch (error) {
    throw new Error(`${where} is not JSON: ${messageOf(error)}`);
  }
  const nodes: unknown = (file as { nodes?: unknown } | null)?.nodes;
  if (!Array.isArray(nodes)) throw new Error(`${where} has no list "nodes"`);
  if (nodes.length === 0) throw new Error(`${where} lists no node`);
  return nodeList(nodes.map((node, index) => nodeAddress(node?.id, node?.url, `${where}, node ${index + 1}`)), where);
}

/** The version of the contract that the pages of a world run blocks by (`PROGRAM_API` of ../host/HostFolder), from the text of its world file, if it says one. */
export function readApi(text: string): number | undefined {
  const api: unknown = (JSON.parse(text) as { api?: unknown } | null)?.api;
  return Number.isInteger(api) && (api as number) >= 1 ? (api as number) : undefined;
}

/** Where the list of a world is published: beside its page, whose address this is given. */
export function listBeside(page: string): string {
  return new URL('world.json', page).href;
}

/** What `followWorld` is given. */
export interface Following {
  /** Where the list is: an https address, or an http one of this very computer. */
  url: string;
  /**
   * Called with the list each time it was read, also when it is the one that was read before, with what `readApi`
   * finds beside it, and with the world's areas (`readWorld`), none if it has none.
   */
  onNodes: (nodes: NodeAddress[], api: number | undefined, areas: Area[]) => void;
  /**
   * Called with a sentence when the list cannot be read or taken, and not again until it was read once more. It may have
   * a piece of what stands there instead, as it is: line breaks and whatever else a terminal would obey.
   */
  report?: (line: string) => void;
  /** What reads it, and how often that is done in milliseconds. The platform's, and every two minutes, if left out. */
  fetch?: typeof globalThis.fetch;
  everyMs?: number;
  /**
   * What is waited for before a list is first taken: the loading of the client's WebAssembly module, by which the
   * rules of areas are checked. Where it is loaded already, as in a host, it is left out. If it fails, a list
   * with areas cannot be taken, and one without can.
   */
  ready?: Promise<unknown>;
}

/** Reads the published list at once and then again and again, until it is stopped: sooner as long as it has never been read (`FIRST_RETRY_MS`). */
export function followWorld({ url, onNodes, report, fetch = globalThis.fetch, everyMs = EVERY_MS, ready }: Following): { stop(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading: AbortController | undefined;
  let stopped = false;
  let failed = false;
  let retryMs = FIRST_RETRY_MS;

  async function look(): Promise<void> {
    reading = new AbortController();
    const limit = setTimeout(() => reading?.abort(new Error(`it was not there within ${READ_MS / 1000} s`)), READ_MS);
    let nodes: NodeAddress[] | undefined;
    let areas: Area[] = [];
    let api: number | undefined;
    let wrong: string | undefined;
    try {
      const text = await textAt(url, fetch, reading.signal);
      await ready?.catch(() => {});
      ({ nodes, areas } = readWorld(text));
      api = readApi(text);
    } catch (error) {
      wrong = messageOf(error);
    }
    clearTimeout(limit);
    if (stopped) return;
    // The next look is settled before anybody hears of this one, so that no listener can keep it from coming.
    if (nodes) retryMs = everyMs;
    timer = setTimeout(look, Math.min(retryMs, everyMs) * (1 - JITTER + 2 * JITTER * Math.random()));
    retryMs *= 2;
    const before = failed;
    failed = wrong !== undefined;
    if (nodes) onNodes(nodes, api, areas);
    else if (!before) report?.(`the list of nodes at ${url} cannot be taken, and the one there is stays: ${wrong}`);
  }

  void look();
  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
      reading?.abort();
    },
  };
}

/**
 * The text at an address, which must not be longer than `MOST_BYTES`. Every address on the way there is held to
 * the rule for one (`allowed`). A browser does not say where an answer leads, so there one that leads elsewhere is
 * a failure: a page reads the list from beside itself.
 */
async function textAt(url: string, fetch: typeof globalThis.fetch, signal: AbortSignal): Promise<string> {
  for (let at = url, hops = 0; hops <= MOST_REDIRECTS; hops += 1) {
    if (!allowed(at)) throw new Error(`${at} is neither an https address nor one of this computer`);
    const answer = await fetch(at, { redirect: 'manual', cache: 'no-cache', credentials: 'omit', signal });
    const next = answer.status >= 300 && answer.status < 400 ? answer.headers.get('location') : null;
    if (next === null) {
      if (answer.status !== 200 || !answer.body) throw new Error(answer.status === 0 ? 'it leads elsewhere' : `the answer is ${answer.status}`);
      return await text(answer.body);
    }
    answer.body?.cancel().catch(() => {});
    at = new URL(next, at).href;
  }
  throw new Error('it leads from one address to the next');
}

/** Whether a list may be read there: over https, or over http from this very computer, which nobody on the way can change either. */
function allowed(address: string): boolean {
  const { protocol, hostname } = new URL(address);
  return protocol === 'https:' || (protocol === 'http:' && /^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname));
}

/**
 * All of a body as text, given up as soon as it is longer than `MOST_BYTES`. It has to be UTF-8, and a byte order mark
 * stays in it, so that it is not taken for JSON: a node takes neither, and a list that some take and others do not would
 * be two lists.
 */
async function text(body: ReadableStream<Uint8Array>): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let read = '';
  let length = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    length += part.value.length;
    if (length > MOST_BYTES) {
      reader.cancel().catch(() => {});
      throw new Error(`it is longer than ${MOST_BYTES / 1024} KiB`);
    }
    read += decoder.decode(part.value, { stream: true });
  }
  return read + decoder.decode();
}

/** What an error says, with the reason the platform gives beside it: a request that failed says no more than that by itself. */
function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.message} (${error.cause.message})` : error.message;
}

// The world file: which nodes a world has, and where its page is. Every node, host and page of a world
// goes by the same list, so all of them read it from one file, `world.json` at the top of the repository:
//
//     { "page": "https://world.example/", "nodes": [{ "id": "<64 hex digits>", "url": "wss://node.example" }] }
//
// `page` is left out where the world has no public page. Then everybody's own computer serves it, and the list
// is as this file has it for as long as a host runs. A world with a page publishes its list beside it, and a
// host takes that one, also when it changes (packages/engine/extras/world/WorldList.ts, which has the rules for a list).
// The file may also have `areas`, which hand districts to some of the nodes with rules of their own for blocks
// there (WorldList.ts has their form).

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import type { NodeAddress } from '../../../packages/engine/extras/transport/Transport.ts';
import { listBeside, readAreas, readNodes, worldError } from '../../../packages/engine/extras/world/WorldList.ts';
import type { Area } from '../../../packages/engine/extras/world/WorldList.ts';
import { initSync } from '../../../packages/engine/wasm/mv_client_web.js';
import { Refusal, codeOf, messageOf } from './errors.ts';
import { clientModule } from './format.ts';

/** The repository's own world file, wherever the command is called from. */
export const WORLD_FILE: string = fileURLToPath(new URL('../../../world.json', import.meta.url));

/** The address of the page as whoever visits serves it to themselves, from a clone (`apps/web`'s dev server). */
export const LOCAL_PAGE = 'http://localhost:7701/';

/** What a world file says. */
export interface WorldFile {
  /** The address of the world's page, or `LOCAL_PAGE`. */
  page: string;
  /** The world's whole list of nodes, as the file has it. */
  nodes: NodeAddress[];
  /** The world's areas, none if the file has none. */
  areas: Area[];
}

/**
 * Reads the world file at `path`. It throws a `Refusal` with status 2 for one that is not in order, lists no node
 * or has areas that break a rule of a world: the client's module, which says so, is loaded for that.
 */
export async function readWorld(path: string): Promise<WorldFile> {
  const where = `the world file ${path}`;
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    throw new Refusal(`${where} cannot be read (${codeOf(error)})`);
  }
  let nodes: NodeAddress[];
  try {
    nodes = readNodes(text, where);
  } catch (error) {
    const advice = ", so there is nobody to ask for ground: write the world's nodes into it, name another file with --world <file>, or give each node with --node <id>@<ws url>";
    throw new Refusal(messageOf(error) + (messageOf(error) === `${where} lists no node` ? advice : ''));
  }
  const file = JSON.parse(text) as { page?: unknown };
  const { page = LOCAL_PAGE } = file;
  if (typeof page !== 'string' || !/^https?:\/\/[^/]/.test(page) || !URL.canParse(page)) {
    throw new Refusal(`${where}: "page" is an address that starts with https:// or http://`);
  }
  let areas: Area[];
  try {
    areas = readAreas(file, where);
  } catch (error) {
    throw new Refusal(messageOf(error));
  }
  if (areas.length > 0) {
    initSync({ module: await clientModule() });
    const wrong = worldError(nodes.map(({ id }) => id), areas);
    if (wrong !== undefined) throw new Refusal(`${where}: ${wrong}`);
  }
  return { nodes, areas, page: new URL(page).href };
}

/** Where the list of this world is published, or `undefined` for a world without a public page, whose list stays as it is. */
export function publishedList({ page }: WorldFile): string | undefined {
  return page === LOCAL_PAGE ? undefined : listBeside(page);
}

/** These nodes of a list, with those that `--reach` names at the addresses it gives. */
export function reached(nodes: NodeAddress[], reach: readonly NodeAddress[]): NodeAddress[] {
  return nodes.map((node) => reach.find(({ id }) => id === node.id) ?? node);
}

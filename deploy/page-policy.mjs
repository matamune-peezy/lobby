// The page's Content-Security-Policy, written from the world file it is served beside, since the policy names that
// file's nodes and relays. The public page's web server takes it from here (the install of lobby.ws's own server runs
// this), and apps/web/tests/built.mjs tries the built page with it.
//
//   node deploy/page-policy.mjs <world.json>    prints the Caddy line that sends it, for `import` (the page's Caddy file)
//
// What a script on the page can read, its policy is the second step that keeps from leaving: `connect-src` lets the
// page reach its own server, the world's nodes and the world's relays, and nothing else. A page
// that is open while the list gains a node does not reach that node before it is loaded again. A world file it cannot
// make a policy of is refused, and then nothing is deployed.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The origins of `world` (a world file, as JSON makes it) that the page connects to: for each node the origin of its
 * WebSocket and of its HTTP answers (far previews, `fetchSkyline`), and for each relay its WebSocket's. A node's path
 * is left out, so that a node anywhere at that origin is allowed. It throws for an address that is no ws:// or wss://
 * address, and for an IPv6 one, which a policy cannot name.
 */
export function reached(world) {
  const nodes = Array.isArray(world?.nodes) ? world.nodes : [];
  const relays = Array.isArray(world?.relays) ? world.relays : [];
  const origins = new Set();
  const origin = (url, schemes) => {
    const address = typeof url === 'string' && URL.canParse(url) ? new URL(url) : undefined;
    if (!address || !(address.protocol in schemes)) throw new Error(`not an address of a node or relay: ${JSON.stringify(url)}`);
    if (address.hostname.startsWith('[')) throw new Error(`a policy cannot name an IPv6 address: ${url}`);
    if (!/^[\w.-]+$/.test(address.hostname)) throw new Error(`not a name a policy can hold: ${url}`);
    return schemes[address.protocol].map((scheme) => `${scheme}//${address.host}`);
  };
  for (const node of nodes) for (const one of origin(node?.url, { 'ws:': ['ws:', 'http:'], 'wss:': ['wss:', 'https:'] })) origins.add(one);
  for (const relay of relays) for (const one of origin(relay, { 'wss:': ['wss:'] })) origins.add(one);
  return [...origins];
}

/** The page's policy, a directive each, for `world`. */
export function pagePolicy(world) {
  return [
    "default-src 'none'", // what is not named below is not loaded: no picture, font, sound or plugin from anywhere
    // 'self': the page's own files. 'unsafe-inline': the one script of the sandbox's frame, which the frame's own
    // policy allows by its hash; that hash changes with every change of the engine, and a wrong one here would
    // stop every block. 'unsafe-eval': a block's program may evaluate text, and the page compiles its
    // WebAssembly. blob: the program's files. Both 'unsafe-' could go once the sandbox's frame is a file of its own
    // with a policy of its own, which no longer inherits this one.
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:",
    "script-src-attr 'none'", // no script in an attribute (`onerror=`), which is how text from a stranger would run one
    "worker-src 'self' blob:", // 'self': the gate. blob: the worker a program runs in.
    // 'self': the WebAssembly, the list of nodes, and a node behind the page's own server. Then the world's nodes,
    // their WebSockets and their previews, and its relays: nowhere else, so that what a script reads stays here.
    `connect-src ${["'self'", ...reached(world)].join(' ')}`,
    "style-src 'unsafe-inline'", // the page's styles stand in index.html
    "base-uri 'none'", // nothing may move the page's addresses to another site
    "form-action 'none'", // there is no form
    // The one frame that is loaded: the check page, which takes pictures of a person's own block (TabPreview.ts). The
    // sandbox's frames are written in place and load nothing.
    "frame-src 'self'",
    "frame-ancestors 'self'", // no other site may show the page in a frame
  ];
}

/** The Caddy line that sends the policy with what `@page` matches. */
export function caddyLine(world) {
  return `header @page Content-Security-Policy "${pagePolicy(world).join('; ')}"\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [path] = process.argv.slice(2);
  if (!path) {
    console.error('usage: node deploy/page-policy.mjs <world.json>');
    process.exit(2);
  }
  try {
    process.stdout.write(caddyLine(JSON.parse(readFileSync(path, 'utf8'))));
  } catch (error) {
    console.error(`page-policy: ${path}: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}

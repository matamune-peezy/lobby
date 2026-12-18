// The command `mv-host` as it is, but for one thing: it reads a published list of nodes twice a second and not
// every two minutes, so that tests/updates.test.mjs need not wait that long for a change of it.

import { readyWasm } from '../../../../packages/engine/extras/world/prebuilt.ts';

readyWasm();
const { startHost } = await import('../../src/host.ts');
const { main } = await import('../../src/main.ts');

const status = await main(process.argv.slice(2), {
  startHost: ({ follows, ...options }) => startHost({ ...options, ...(follows && { follows: { ...follows, everyMs: 500 } }) }),
});
process.exitCode = status;
setTimeout(() => process.exit(status), 2000).unref();

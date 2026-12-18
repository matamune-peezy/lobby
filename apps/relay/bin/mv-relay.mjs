#!/usr/bin/env node
// The command `mv-relay`. Node takes the types off `src/relay.ts` as it loads it, so there is no build.

const { main } = await import('../src/relay.ts');
process.exitCode = await main(process.argv.slice(2));

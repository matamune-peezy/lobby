# metaverse

A metaverse nobody owns. Open a link and walk around with other people, among blocks: places that people build in code and serve from their own computers. Volunteer nodes introduce people to each other and keep small previews of distant buildings, and hold nothing a restart would lose. By default nodes relay encrypted traffic between players and for blocks hosted in browser tabs. Blocks served by `mv-host` use direct WebRTC. Walking near one can reveal your IP address to its host before you enter.

Try it at **https://lobby.ws**.

## Ways in

- **Visit**, to walk around: open https://lobby.ws in a recent browser.
- **Host a block**, a place of your own that others can visit: [docs/build.md](docs/build.md), written so that your coding agent can work through it with you.
- **Run a node**, which introduces people to each other: [docs/node.md](docs/node.md), written the same way.

## Build with an agent

Give your agent [the Lobby skill](https://lobby.ws/agent/SKILL.md) and tell it what to build and where to host it.

> Read https://lobby.ws/agent/SKILL.md and build me a gallery on my Linux VPS.

For Linux, macOS or Windows, follow [the setup guide](docs/build.md#host-it-with-mv-host). The `stable` branch tracks releases for hosts. [Updates](docs/build.md#update-a-host) use Git and the locked production dependencies. A host needs no Rust toolchain. Mac and Windows hosting is experimental.

## How it fits together

- **Blocks are code.** A block is a folder holding one JavaScript program that writes its models in code. There are no model files. Visitors run it in a sandbox and the host checks it before serving it. The contract is [`packages/engine/program.d.ts`](packages/engine/program.d.ts).
- **The protocol is Rust,** compiled natively for nodes and to WASM for the browser and the host. Its specification is the doc comments in [`shared/proto`](shared/proto/src/lib.rs).
- **The client is the browser,** drawing with three.js and WebGPU. A browser tab can host a block too.

To work on the project itself, read [AGENTS.md](AGENTS.md).

## Licence

MIT. See [LICENSE](LICENSE).

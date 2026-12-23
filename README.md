# metaverse

A metaverse nobody owns. Open a link and walk around with other people, among blocks: places that people build in code and serve from their own computers. Volunteer nodes introduce people to each other and keep small previews of distant buildings, and hold nothing a restart would lose. By default nodes relay encrypted traffic between players. Blocks are served by `mv-host`, which visitors connect to directly, over HTTPS or WebRTC. Walking near one can reveal your IP address to its host before you enter.

Try it at **https://lobby.ws**.

## Ways in

- **Visit**, to walk around: open https://lobby.ws in a recent browser.
- **Host a block**, a place of your own that others can visit: [docs/build.md](docs/build.md), written so that your coding agent can work through it with you.
- **Run a node**, which introduces people to each other: [docs/node.md](docs/node.md), written the same way.

## Make an avatar

Open **Tab → User → Avatar → Choose folder** and pick an empty folder. Open that folder in
your coding agent and paste the copied prompt with a description of your character.
New folders include modeling instructions in `AGENTS.md` and `CLAUDE.md`. Your
agent can edit the JSON directly or adapt the optional `build.mjs` example.
`node build.mjs` estimates costs and `node build.mjs --write` replaces `avatar.json`.

Leave Lobby open while the agent works. The page checks each save of `avatar.json`
and writes three previews and `avatar-status.txt` beside it. You can reopen the same
folder for edits. Browsers without live folder access can import the JSON instead.

**Wear** saves your choice in this browser and shares the drawing with nearby players,
even as a guest. Press **V** to see yourself. **Use default** restores the original look.
Describe your character and any style you have in mind. Your agent can design
the whole avatar from parts on a humanoid or quadruped rig. The humanoid
`look` preset is optional.
Existing parts arrays still make humanoids. The drawing is limited to 5,000 triangles
and 900 packed bytes. Ovals and tubes can use more sides without increasing the
message size. Older viewers show a ghost when a drawing exceeds their triangle
limit or uses an unfamiliar shape or body format. Each viewer makes the
distant sprite locally. People seen only through a node's anonymous crowd stay ghosts.

## Make a mount

Outside, **F** gets you on and off a motorbike. A mount of your own lives in the same
folder as your avatar: `mount.json` is how it looks and `ride.js` is how it goes. Open
**Tab → User → Mount → Choose folder**, pick that folder or an empty one, and paste the
copied prompt into your coding agent. `MOUNT.md` in the folder has the instructions.

You ride each save at once. `mount-status.txt` and three pictures beside the files say what
came of it. Nearby players get the look, up to 320 packed bytes and 2,000 triangles. The code
runs in a sandbox on your page alone. Browsers without live folder access can import both files.

## Make emotes

Hold **G**, aim at a motion and release. On touch screens drag from the smile button.
Release in the centre to cancel. Choose a loop again to stop it. **Sit**, **Lay** and **Dance**
also stop when you move.

In **Tab → User → Emotes**, select a slot to preview it or assign a built-in motion.
Choose your avatar folder to get `emotes.js` and `EMOTES.md`, then use **Copy for your agent**
or edit the example yourself. Each save updates the wheel, `emotes-status.txt` and a sheet
of poses in `emotes-preview.png`. A rejected save leaves the last working motions in place.
You can also import `emotes.js` directly.

The script runs in a sandbox on your page. Nearby players receive only the motion you play,
up to 4 KiB for a custom clip. Four-legged avatars nod when you emote.

## Build with an agent

Give your agent [the Lobby skill](https://lobby.ws/agent/SKILL.md) and tell it what to build and where to host it.

> Read https://lobby.ws/agent/SKILL.md and build me a gallery on my Linux VPS.

For Linux, macOS or Windows, follow [the setup guide](docs/build.md#host-it-with-mv-host). The `stable` branch tracks releases for hosts. [Updates](docs/build.md#update-a-host) use Git and the locked production dependencies. A host needs no Rust toolchain. Mac and Windows hosting is experimental.

## How it fits together

- **Blocks are code.** A block is a folder holding one JavaScript program that writes its models in code. There are no model files. Visitors run it in a sandbox and the host checks it before serving it. The contract is [`packages/engine/program.d.ts`](packages/engine/program.d.ts).
- **The protocol is Rust,** compiled natively for nodes and to WASM for the browser and the host. Its specification is the doc comments in [`shared/proto`](shared/proto/src/lib.rs).
- **The client is the browser,** drawing with three.js and WebGPU.

To work on the project itself, read [AGENTS.md](AGENTS.md).

## Licence

MIT. See [LICENSE](LICENSE).

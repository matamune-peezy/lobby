# Versions

A release is the whole of one deploy of lobby.ws: the page, the node and `mv-host` as they were deployed together. `RELEASE` in `shared/proto` goes up by one with each deploy of lobby.ws. The page shows it in the tablet under More, `mv-host status` on its `release` line, and the node with the versions it speaks.

Each release names three versions, each of which goes up only when what it covers changes:

- `NODE_VERSION`, between a client and a node, in `shared/proto`.
- `PEER_VERSION`, between two peers, in `shared/proto`.
- `PROGRAM_API`, the contract between a block's program and the engine, in `packages/engine/extras/host/HostFolder.ts` and as `api` in `world.json`. What an author changes for a new one is below.

A deploy adds its row here.

| Date | Release | NODE_VERSION | PEER_VERSION | PROGRAM_API | What it was |
|---|---|---|---|---|---|
| 2026-12-18 | 1 | 1 | 1 | 1 | Versions start again at 1. |

## What an author changes

For a coding agent whose block was written for an older version of the contract: `"api"` in its `block.json` says for which one, and a block that says nothing is taken for version 1. Work through every part below that is newer, the oldest first, then set `"api"` to the version you have arrived at, run `mv-host validate` (or save it where a page hosts it), and look at the block again. The contract itself is `program.d.ts`; this says only what stopped working.

Each release that raises `PROGRAM_API` adds its part here, newest first, under a heading `### Release R, version N: what changed`.

### Release 1, version 1: versions start again

Version 1 is the contract as release 1 has it, and nothing before it is described here. A block written before release 1 may say `"api"` 2 to 5, which a copy of release 1 refuses as newer than it knows: whatever it says, set its `"api"` to 1, then check it and look at it again.

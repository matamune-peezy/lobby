# The page and a few home blocks, each built in a stage of its own: `docker build --target page` or `--target homes`.
# The page is apps/web/dist of the `page` stage; the homes are /srv/homes of the `homes` stage, with the Node they
# run on. Build it from the top of the repository: docker build -f deploy/Dockerfile --target page .
# What of the repository goes into the build is listed in /.dockerignore.

FROM node:26-slim AS page
WORKDIR /src
RUN npm install --global pnpm@12.16.1
COPY package.json* pnpm-lock.yaml pnpm-workspace.yaml world.json ./
COPY packages/engine packages/engine
COPY packages/prebuilt packages/prebuilt
COPY apps/web apps/web
# What a block that is drawn in the page begins with (apps/web/src/blockKit.ts).
COPY dev/blocks/starter dev/blocks/starter
# The guide to building a block, which goes into a block made in the page as its AGENTS.md (the same file).
COPY docs/build.md docs/build.md
COPY skills/lobby/SKILL.md skills/lobby/SKILL.md
COPY apps/host/package.json apps/host/package.json
# No script of a package is run: the one that has any makes the host's WebRTC, which the page does not use.
RUN pnpm install --frozen-lockfile --ignore-scripts --filter 'mv-web...'
RUN cd apps/web && node node_modules/vite/bin/vite.js build
# Compressed here once: done anew for each request it would be the cheapest way to keep the one core busy.
RUN find apps/web/dist -type f \( -name '*.html' -o -name '*.js' -o -name '*.mjs' -o -name '*.wasm' \) -exec gzip -k9 {} +

# The home blocks are folders of blocks/ at the top of the repository, which git does not hold: whoever builds this
# stage has them there, and /.dockerignore names those that go in.
FROM node:26-slim AS homes
WORKDIR /srv/homes
RUN npm install --global pnpm@12.16.1
COPY package.json* pnpm-lock.yaml pnpm-workspace.yaml world.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/host apps/host
COPY docs/build.md docs/build.md
COPY packages/engine packages/engine
COPY packages/prebuilt packages/prebuilt
RUN pnpm install --frozen-lockfile --prod --filter 'mv-host...'
COPY blocks blocks
# Each is checked here, so that one that fails never gets into an image. The check also puts the engine's WASM
# in its place, which the user the hosts run as may not.
RUN for block in blocks/*/; do node apps/host/bin/mv-host.mjs validate "$block" || exit 1; done

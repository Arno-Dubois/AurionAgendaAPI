# The base image, pinned by digest: a tag can be pushed again with other contents, a digest
# cannot. Dependabot proposes new versions and digests (after a week). The Node version is
# the one in devEngines.runtime in package.json, so pnpm does not download another Node; the
# packaging test fails until both match (steps in .github/dependabot.yml). No `# syntax=` line: the Dockerfile frontend built
# into the engine is used, rather than one pulled from Docker Hub.
FROM node:26.13.1-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS base

# ---- pnpm: the package manager pinned in package.json ----------------------------------
FROM base AS pnpm
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# Installs "packageManager" (pnpm@x.y.z) with npm rather than corepack, whose bundled
# signing keys lag behind pnpm releases. Install scripts are off, then only pnpm's own runs:
# it replaces the `pnpm` placeholder with the native binary for this platform. The
# placeholder is a script without a shebang, which BuildKit's built-in QEMU (used for arm64
# when the host's emulator is unavailable) refuses to run: "Exec format error".
RUN npm install --global --no-audit --no-fund --ignore-scripts \
      "$(node -p 'require("./package.json").packageManager')" \
    && node "$(npm root --global)/pnpm/install.js" \
    && pnpm --version

# ---- deps: production dependencies only ---------------------------------------------------
# Its own stage so that the node_modules layer of the final image only changes with the
# lockfile, not with every code change.
FROM pnpm AS deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --store-dir /pnpm/store

# ---- build: compile TypeScript ------------------------------------------------------------
FROM pnpm AS build
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm build

# ---- runtime ----------------------------------------------------------------------------
FROM base AS runtime

LABEL org.opencontainers.image.title="AurionAgendaAPI" \
      org.opencontainers.image.description="Self-hosted REST API and iCal feed for your JUNIA Aurion schedule." \
      org.opencontainers.image.source="https://github.com/Arno-Dubois/AurionAgendaAPI" \
      org.opencontainers.image.licenses="MIT"

# The app needs neither npm, npx, corepack nor yarn: fewer tools, fewer CVEs to patch.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

WORKDIR /app
# Owned by root and read-only for the app: a compromised process cannot rewrite its code.
COPY package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

USER node
EXPOSE 3000

# /health does not contact Aurion, so a school outage does not restart the container.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/health" || exit 1

# main.ts handles SIGTERM itself (graceful shutdown), so node can run as PID 1.
CMD ["node", "--enable-source-maps", "dist/main.js"]

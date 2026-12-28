FROM node:22.23.2-bookworm-slim AS build
WORKDIR /app
COPY deploy/directory/package*.json ./
RUN --mount=type=cache,id=omb-directory-npm,target=/root/.npm npm ci --prefer-offline --fetch-timeout=1800000 --ignore-scripts --no-fund --no-audit
COPY server server
COPY shared shared
COPY packages/phone-protocol/src packages/phone-protocol/src
COPY companion/src companion/src
COPY electron/*.mjs electron/
RUN ./node_modules/.bin/esbuild server/directory-server.ts server/directory-embedding.worker.ts --bundle --packages=external --platform=node --format=esm --outdir=out \
 && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:22.23.2-bookworm-slim
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/package.json ./
COPY --from=build /app/out ./
RUN mkdir /data /control && chown node:node /data /control
ENV OMB_BIND_ADDRESS=0.0.0.0
USER node
CMD ["node", "directory-server.js"]

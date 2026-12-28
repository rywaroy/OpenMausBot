ARG RUNTIME=node:24-bookworm-slim
FROM ${RUNTIME}
WORKDIR /app
COPY --chown=1000:1000 dist-server dist-server
COPY --chown=1000:1000 dist dist
USER 1000:1000
ENTRYPOINT ["node", "/app/dist-server/workspace-client.js"]

FROM node:22-bookworm-slim
WORKDIR /app
COPY --chown=node:node agent.mjs disk-policy.mjs critical-alerts.mjs alert-transports.mjs standalone-auth.mjs standalone-store.mjs cloud-sync.mjs standalone-license.mjs control-panel.mjs panel.html panel.js panel.css /app/
RUN mkdir -p /data && chown node:node /data
USER node
ENV LOG_DATA_DIR=/data LOG_PRESERVE_UNVERIFIED=1
CMD ["node","/app/agent.mjs"]

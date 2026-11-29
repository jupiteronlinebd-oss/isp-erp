FROM node:22-bookworm-slim
WORKDIR /app
COPY --chown=node:node agent.mjs /app/agent.mjs
RUN mkdir -p /data && chown node:node /data
USER node
ENV LOG_DATA_DIR=/data
CMD ["node","/app/agent.mjs"]

# Internal qualification image, not a customer ERP runtime or distribution.
FROM node:22-bookworm-slim
WORKDIR /opt/erp
COPY package.json package-lock.json ./
RUN npm ci --include=optional --no-audit --no-fund
COPY . .
RUN npm run build
USER node
CMD ["node","scripts/test-portable-runtime.mjs"]

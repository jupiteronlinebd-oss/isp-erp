# Build this toolchain on approved infrastructure before enabling direct CI.
# BASE_IMAGE must be an independently reviewed Debian/Ubuntu Node 22 image,
# pinned by registry digest. No application source or credentials enter the image.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
ARG BASE_IMAGE

USER root
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    NODE_PATH=/opt/ci-browser/node_modules \
    PATH=/opt/ci-browser/node_modules/.bin:${PATH} \
    WRANGLER_SEND_METRICS=false \
    CI=true

# Package installation is confined to the image. Nothing installs host packages
# or grants privileges to the CI account. Reject an unpinned or incompatible base.
RUN node -e 'if (!/^.+@sha256:[0-9a-f]{64}$/.test(process.argv[1])) throw Error("BASE_IMAGE must use a sha256 registry digest"); if (process.versions.node.split(".")[0] !== "22") throw Error("Node 22 is required"); require("node:sqlite"); if (typeof require("node:module").registerHooks !== "function") throw Error("Node 22 with module.registerHooks is required")' "$BASE_IMAGE" \
    && command -v apt-get \
    && command -v npm \
    && apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends bash ca-certificates git python3 \
    && mkdir -p /opt/ci-browser /ms-playwright /workspace /ci-home \
    && npm --prefix /opt/ci-browser install --ignore-scripts --no-audit --no-fund --save-exact playwright@1.62.1 \
    && env -u PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD /opt/ci-browser/node_modules/.bin/playwright install --with-deps chromium \
    && node -e 'const fs = require("node:fs"); const pkg = require("/opt/ci-browser/node_modules/playwright/package.json"); if (pkg.version !== "1.62.1") throw Error("Unexpected Playwright version"); fs.accessSync(require("/opt/ci-browser/node_modules/playwright").chromium.executablePath(), fs.constants.X_OK)' \
    && python3 -c 'import sqlite3, ssl; print("Python SQLite/TLS prerequisites ready")' \
    && git --version \
    && chmod -R a+rX /opt/ci-browser /ms-playwright \
    && chmod 0755 /workspace /ci-home \
    && rm -rf /var/lib/apt/lists/* /root/.npm

# The controller overrides this with the dedicated non-root host CI UID:GID,
# and bind-mounts only its per-run source and empty home directories.
USER 65532:65532
WORKDIR /workspace
ENTRYPOINT []
CMD ["node", "--version"]

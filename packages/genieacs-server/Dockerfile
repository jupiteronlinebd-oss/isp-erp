ARG NODE_IMAGE
FROM ${NODE_IMAGE}
WORKDIR /opt/genieacs
COPY genieacs.tgz /tmp/genieacs.tgz
RUN echo '9b404aa81b94bff39158ebfde0c3b5c795a8eb307cd8e334f301a151c0056352  /tmp/genieacs.tgz' | sha256sum -c - \
    && tar -xzf /tmp/genieacs.tgz --strip-components=1 \
    && npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && test -f bin/genieacs-cwmp && test -f bin/genieacs-nbi \
    && rm /tmp/genieacs.tgz && npm cache clean --force
COPY runtime.cjs device-auth.cjs /opt/jupiter/
COPY device-auth.cjs /opt/jupiter/ext/device-auth.js
USER 1000:1000
ENTRYPOINT ["node", "/opt/jupiter/runtime.cjs"]

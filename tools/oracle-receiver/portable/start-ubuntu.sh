#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
: "${COLLECTOR_DB_PATH:?Set the absolute path on the chosen local volume}"
: "${COLLECTOR_TOKEN:?Supply the collector secret from a protected environment}"
: "${COLLECTOR_BIND_PORT:?Choose the private listener port}"
export COLLECTOR_BIND_HOST=127.0.0.1
exec python3 -u app/receiver.py

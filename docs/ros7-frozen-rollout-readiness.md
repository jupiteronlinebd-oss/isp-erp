# Stage 3: frozen RouterOS v7 rollout readiness

Exact inspected head: `ce1432645436bb35ff62d5ed960d129089e19849`.

The name planner supports only RouterOS v7 Agent/Hybrid, resolves names using the rule's strict ASCII/branding priority, refuses candidate collisions, and preserves pinned canonical identity or an existing ERP installation. Unverified identity or incomplete inventory cannot generate a candidate. Its output is always non-installable; it does not bind devices, persist credentials, expose a public API, change enabled modes, deliver commands, or generate a third template. Branding and inventory inputs must be sourced by an authorized server caller; the slug is not a tenant key.

The two scripts in `AI_RULES.md` are frozen documentation examples, explicitly not syntax/runtime approved. Other existing installers and review artifacts are not those frozen templates. The Worker currently matches `/api/network-ingest/{id}`, `/api/network-ingest/{id}/ping-targets`, and `/api/network-ingest/{id}/connection-commands`; the frozen PPPoE and backup template routes are not present there. Do not substitute the existing endpoints without validating the contract, and do not silently repair reference bytes.

Installable output remains gated on explicit owner approval of any required frozen-template corrections, authorized serial/tenant binding, collision and migration checks for existing installs, typed commands and response handling, private encrypted backup transport, and real RouterOS v7 import/restore/rollback confirmation. RouterOS v6, API/API-SSL, SNMP and Hybrid fallback behavior remain untouched.

Offline test: `node --experimental-strip-types scripts/test-mikrotik-v7-frozen-naming.mjs`. No RouterOS device, deployment or real credentials used.

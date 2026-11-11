# JupiterBD ERP production deployment trigger

This documentation-only file triggers the existing main-branch Cloudflare Worker deployment after merging UI PR #322, mobile client UI PR #323, and approved dashboard PR #324.

Deployment must be verified from the main-branch workflow's **Deploy Cloudflare Worker** step, not the pull-request build. This commit does not modify application code, billing, D1 schema or telemetry.

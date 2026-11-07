# Staff password recovery setup

The staff password recovery flow supports email links and mobile OTP through an outbound SMS adapter.

## Email (Resend)
Configure these Cloudflare Worker secrets/vars:
- `RESEND_API_KEY` (secret): Resend API key.
- `EMAIL_FROM` (var): verified sender, e.g. `JupiterBD ERP <security@jupiterbd.net>`.
- `APP_BASE_URL` (var): `https://your-erp-hostname` (must match the deployed ERP origin).

Email links expire after five minutes and are single-use. The API returns a generic response to avoid account enumeration.

## SMS gateway (later)
- `SMS_GATEWAY_URL` (var): gateway HTTPS endpoint accepting JSON `{ "to": "...", "message": "..." }`.
- `SMS_GATEWAY_TOKEN` (secret): bearer token.
The adapter sends a six-digit OTP; the database stores only a SHA-256 hash. Do not enable an untrusted or plain-HTTP gateway.

## Deploy
The additive migration is applied by the existing GitHub Actions deploy workflow. Configure Resend secrets before enabling production email recovery. Mobile recovery remains unavailable until the SMS adapter settings are configured.

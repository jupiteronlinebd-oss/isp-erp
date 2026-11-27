# WhatsApp invoice notification setup

Scope: newly generated automatic monthly and activation invoices. Email/SMS, the invoice PDF, existing support/outage messages and customer billing balances are unchanged. Do not reuse these templates for marketing, manual backfill, or payment receipts.

## Templates ready to submit to WhatsApp Manager

Use **Utility**, template name **`jupiterbd_invoice_ready`**, and positional parameters. Submit the approved language variant for your sender account. Meta must approve templates before any sends.

**English (US)**

> Your Jupiter Online Services invoice {{1}} is ready. Invoice amount: {{2}}. Bill due date: {{3}}. Sign in to view and pay your bill: {{4}}. If you already paid, check the balance in your account.

**Bangla**

> জুপিটার অনলাইন সার্ভিসেসের আপনার ইনভয়েস {{1}} তৈরি হয়েছে। বিলের পরিমাণ {{2}}। পরিশোধের শেষ তারিখ {{3}}। বিল দেখতে বা পরিশোধ করতে লগইন করুন: {{4}}। আগে পরিশোধ করে থাকলে অ্যাকাউন্টে বকেয়া দেখে নিন।

Example values, in the same order: `DEMO-001`, `BDT 525.00`, `2026-12-20`, `https://erp.jupiterbd.net/client/login`. Use the approved template's exact language code. Choose the Bangla variant in WhatsApp Manager before setting its code; do not reuse an English-approved variant with a Bangla locale.

## One Worker Secret

Add **`WHATSAPP_INVOICE_API`** as a Cloudflare **Secret**, not a plain-text variable or GitHub file. Enter your actual values directly in Cloudflare; do not send the secret in chat. The shape is:

```json
{
  "accessToken": "<Meta messaging access token>",
  "phoneNumberId": "<WhatsApp business phone number ID>",
  "graphVersion": "<supported version selected in your Meta app, e.g. v25.0>",
  "appSecret": "<Meta App Secret for webhook signature validation>",
  "verifyToken": "<random private string of 20+ characters>",
  "template": "jupiterbd_invoice_ready",
  "language": "en_US"
}
```

Register callback `https://erp.jupiterbd.net/api/whatsapp/invoice-webhook` in the Meta app for this sender and subscribe to the **messages** field. Use the same verify token. Missing activation time means callbacks can be configured and no customer messages can go out. Verify a test sender and a knowingly opted-in test recipient on a test environment before adding the `liveFrom` field (UTC RFC 3339, to the second) for future production bills. Do not use a past timestamp as a backfill. Use a new cutoff when re-enabling after an interruption. Only customers who opt in on the authenticated Customer Portal for their current account phone are eligible.

## Staff status

**Billing & Invoice → Invoice Records → WhatsApp**. Queued, accepted by provider, delivered, read, failed and unconfirmed are distinct. A timeout or ambiguous provider response never automatically resends. Provider response bodies and auth details are not recorded in the invoice log and are not sent to any client. The customer only gets the approved notice with invoice number, amount, due date and the sign-in link. The consent screen does not expose staff delivery records.

Apply the additive invoice WhatsApp migration only after checking the live D1 schema and backing up D1. Do not drop or rebuild older notification queues. Two columns are added exactly once to the existing consent table. Roll out code with no `liveFrom` and without the secret first. Stop if the expected live base changed and the compatibility checks have not been re-run.

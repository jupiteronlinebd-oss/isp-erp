# Enterprise Phase-2 — সমাপ্তি ও যাচাই রিপোর্ট

তারিখ: **১ ডিসেম্বর ২০২৬ — Asia/Dhaka**। এই রিপোর্টের পরিসর হলো repository implementation, স্থানীয় typecheck/unit regression এবং reviewable commit/PR। Production activation এর অন্তর্ভুক্ত নয়।

## এই completion change-এ কী সম্পন্ন হয়েছে

### Backup collector authentication — কোড ও স্থানীয় পরীক্ষা সম্পন্ন

বিদ্যমান `/api/network/devices/collector`-এর exact `POST` request এখন staff-session gate পার হয়ে তার নিজস্ব collector authentication-এ পৌঁছায়। এটি authentication এড়িয়ে যাওয়ার পথ নয়: active token hash, assigned agent/device, trusted installation tenant, collection direction, disabled family/setup/export controls, configured adapter, expiring one-use lease এবং current requester authorization প্রত্যেকটি যাচাই হয়। অন্য method বা path এই ছাড় পায় না।

`network_config_backup` OFF থাকলে board থেকে data/controls আসে না, action ও সরাসরি encrypted-download URL বন্ধ থাকে। Staff account নিষ্ক্রিয়, login বন্ধ, authorization revoked, scope/device location বা vendor profile বদলালে পুরোনো capture অনুমতি কার্যকর থাকে না।

Manual text/JSON/XML configuration upload এবং collector capture একই encryption, storage reservation, immutable receipt ও audited download পথ ব্যবহার করে। Budget শূন্য দিয়ে শুরু হয়। Duplicate upload আরেকটি object লেখে না; uncertain storage write reservation ধরে রাখে। Offline decrypt authenticated ciphertext যাচাই করে নতুন `0600` file তৈরি করে এবং overwrite প্রত্যাখ্যান করে।

**সীমা:** নতুন profile flow OLT/switch inventory ব্যবহার করে; বিদ্যমান frozen RouterOS export পথ অপরিবর্তিত। বাস্তব vendor collector adapter-কে তার configured key advertise করতে হবে। এই পরিবর্তন arbitrary SSH/NETCONF/RESTCONF adapter install করে না, hardware restore-ও চালায় না।

### Turbo Boost rate fingerprints — কোড ও স্থানীয় পরীক্ষা সম্পন্ন

অস্থায়ী profile lease customer package, monthly bill, invoice ও expiry বদলায় না। একটি direction কমিয়ে দিয়ে অন্যটি বাড়ানোকে boost ধরা হয় না; unknown/unlimited rate গ্রহণ করা হয় না। পরিচিত higher base rate প্রয়োজন। RouterOS-এর rate syntax অনুযায়ী মূল rx/tx rate তুলনা করা হয়; পুরো normalized rate policy-এর fingerprint সংরক্ষণ করা হয়।

Request fingerprint একই reference দিয়ে ভিন্ন customer/profile/duration/snapshot পুনর্ব্যবহার ঠেকায়। Immutable rate fingerprint একই profile name-এর আড়ালে rate বা burst policy পরিবর্তন শনাক্ত করে। Queue delivery-র শেষ SQL write-এ current rate, customer identity, Internet intent ও active account/scope পুনরায় মিলিয়ে নেওয়া হয়। Rate edit, cancellation বা Internet OFF একই সময়ে ঘটলে পুরোনো command payload পাঠানো হয় না।

`active` এবং `restored` শুধু matching router acknowledgement থেকে আসে। Expiry/cancel/permission বা profile পরিবর্তনে তখনকার canonical customer profile ফেরত পাঠানো হয়। Expired/restoring leases অগ্রাধিকার পায়; reconciliation bounded batch-এ চলে। Failed restoration সর্বোচ্চ তিনটি delivery cycle ও পাঁচ মিনিট cooldown পায়; এরপর explicit operator retry দরকার। Offline router বা changed PPPoE/router identity pending/manual-review অবস্থায় থাকে, মিথ্যা success দেখায় না।

Rate-format reference: [MikroTik PPP AAA](https://help.mikrotik.com/docs/spaces/ROS/pages/132350049/PPP%2BAAA).

## অন্য Phase-2 পরিবর্তনের অবস্থা

| মডিউল | এই worktree-তে অবস্থা | অবশিষ্ট বাস্তব acceptance |
|---|---|---|
| Interactive Fiber GIS | বিদ্যমান canonical map/core/TJ/splitter implementation রাখা; GIS regression PASS | Real survey ও field geometry যাচাই |
| Standalone + ERP Monitoring | একই canonical monitoring engine/profile; tenant tests PASS | Actual installation/collector connectivity |
| Public Billing Mask / Expired PPPoE Portal | Existing masked portal, scope, grace/promise regression PASS | Real captive/RADIUS/Hotspot network setup; শুধু web portal মানে automatic hardware redirect নয় |
| Shared Kiosk Attendance | Existing multiple-shift/device/identity implementation; kiosk suite PASS | Physical kiosk, GPS/selfie ও attendance-device acceptance |
| Dynamic Demo Link | Master-only settings; separate demo origin; hashed token; expiry/revocation; no per-view write | এটি synthetic read-only preview; পূর্ণ ERP login বা provisioned trial tenant নয় |
| Passkey / recovery | Existing WebAuthn/user-verification/recovery isolation suite PASS | Real browser/authenticator/device acceptance; নতুন TOTP implementation দাবি করা হচ্ছে না |
| Double-entry Accounting / BTRC / VAT | Immutable vouchers/postings; atomic reversal+replacement; evidence lineage; numeric signed VAT export; suites PASS | Opening balances, real ledgers ও statutory filing review; automatic NBR/BTRC submission নয় |
| White-label Android App Hub | Android-only update policy ও scoped branding; mobile tests PASS | Signed APK/Expo/store release deferred; নতুন binary বানানো হয়নি |
| Turbo Boost | Immutable request/rate fingerprints, canonical queue, delivery race guard ও verified restoration; suite PASS | Actual router/profile throughput and disconnect/restoration timing |
| SaaS Marketplace | Existing paid settlement preserved; free/trial grants, idempotent period renewal, resource limits; suites PASS | Real merchant/provider acceptance and separately authorized provisioning |
| Digital KYC | Replacement scan removes only old unreviewed autofill; staff/stored edits preserved; suites PASS | Representative real documents and camera quality |
| Technician OTP / ONU barcode | Branch/direct-POP authorization, unique fresh ONU, OTP-bound atomic mapping; suite PASS; OFF hides stored evidence without deleting it | Live ONU collector, SMS/OTP configuration and physical label acceptance |
| POP Wallet | Existing verified commission/credit/reversal engine preserved; suite PASS | Real settlement reconciliation |
| Churn Win-Back | Default-OFF scoped queue; explainable signals; reviewed ticket/outcome/consented SMS; suite PASS | Business acceptance of signals and real authorized SMS provider |
| Multi-vendor Config Backup | Authenticated scoped capture, budget reservation, encryption/receipt, download and offline decrypt; suite PASS | Vendor adapter availability, actual config syntax and isolated hardware restore |

## স্থানীয় যাচাই

**৪৭টি পৃথক unit/regression command PASS** হয়েছে। পূর্ণ `WRANGLER_SEND_METRICS=false npm run typecheck`-ও PASS। এই canonical command স্থানীয় Wrangler types, React Router types এবং `tsc --noEmit` চালায়; Cloudflare Build বা Worker upload করে না। Repository-তে থাকা পুরোনো generated declarations সরাসরি ব্যবহার করে bare `tsc` চালানো canonical verification নয়; fresh types generation প্রয়োজন। Generated runtime-type churn এই feature commit-এ অন্তর্ভুক্ত করা হয়নি।

- Node: `v24.22.3`; local isolated SQLite/D1/R2 fixtures, synthetic WebAuthn/provider responses।
- ২৪টি workflow YAML: actionlint PASS।
- ২১৪টি Bash run block: syntax PASS।
- সব referenced workflow test script উপস্থিত।
- Oracle CI jobs-এর label: `[self-hosted, Linux, ARM64, oracle-dnsb-log]`; কোনো paid hosted fallback নেই।
- GitHub Actions চালু হয়েছে বলে দাবি করা হচ্ছে না। Owner-এর দেওয়া organization billing lock কারণ ধরে পুনঃতদন্ত বন্ধ করা হয়েছে; local verification আলাদাভাবে নথিবদ্ধ।

সম্পূর্ণ command/result তালিকা: [local verification JSON](enterprise-phase2-local-verification.json)। Actual React components থেকে তৈরি synthetic [Normal/Dark local preview](previews/enterprise-phase2.html)। Preview-এর form/link কোনো live action চালায় না।

পরীক্ষায় ধরা এবং ঠিক করা ত্রুটির মধ্যে ছিল Turbo nullable typing, পুরোনো delivery test fixture-এর নতুন dependency, negative VAT CSV-কে numeric রাখা এবং collector helper-এর rejected Response সঠিকভাবে `await` করে ফেরত দেওয়া। Final-write rate/cancel/OFF races, strict feature-OFF export এবং stored ONU evidence masking-এর regression-ও যুক্ত হয়েছে।

## Deployment ও cost সুরক্ষা

- এই কাজের জন্য **কোনো Cloudflare-managed Build, preview build, upload বা deployment চালানো হয়নি**।
- Worker Build configuration: `previews_enabled=false`, production ও preview `path_excludes=["*"]`; main preview trigger list খালি।
- Production Worker **#1316**: version `49132ff9-a928-4b7d-8260-3ea36526e44f`, **100% traffic**; deployment `7c148051-9151-4ad2-ad58-0ccca91cfaa6` সংরক্ষিত।
- Live D1 migration, existing-device command, external SMS/payment, mobile build এবং frozen RouterOS script পরিবর্তন হয়নি।
- Feature flags `night_boost`, `field_onu_barcode`, `network_config_backup`, `churn_optical` default OFF; existing core modules এবং stored records রাখা হয়েছে।

### নতুন migrations — production-এ প্রয়োগ করা হয়নি

ERP business DB, existing foundational migrations-এর পরে:

1. `migrations/2026-11-30-phase2-customer-retention.sql`
2. `migrations/2026-12-01-phase2-field-onu.sql`
3. `migrations/2026-12-01-phase2-network-backup.sql`
4. `migrations/2026-12-01-turbo-boost.sql`
5. `migrations/2026-12-04-accounting-immutable-corrections.sql`

শুধু isolated control-plane `CONTROL_DB`:

1. `apps/control-plane/migrations/2026-11-30-phase2-subscription-access.sql`
2. `apps/control-plane/migrations/2026-11-30-phase2-demo-links.sql`

Control-plane migrations ERP business DB-তে চালানো যাবে না। Demo-র জন্য পৃথক `SAAS_DEMO_ORIGIN` দরকার। Feature enable/deploy এই completion task-এর অংশ নয়; Production #1316 frozen রাখা হয়েছে।

## PR #919-এর পরের পূর্ণ তালিকা

GitHub API থেকে PR state যাচাই করা হয়েছে। **Draft/Open এবং Merged আলাদা অবস্থা**; local test PASS-কে merge বা deployment বলা হয়নি। আগের কিছু open draft-এর substantial implementation audited main snapshot-এ উপস্থিত থাকলেও PR-কে merged বলা যাবে না।

<!-- PR-INVENTORY-START -->
| PR | Feature | GitHub state |
|---|---|---|
| [#920](https://github.com/jupiteronlinebd-oss/isp-erp/pull/920) | Smart NOC, Support Assistant, WiFi fallback | Open draft |
| [#921](https://github.com/jupiteronlinebd-oss/isp-erp/pull/921) | Interactive Fiber GIS | Open draft |
| [#922](https://github.com/jupiteronlinebd-oss/isp-erp/pull/922) | Standalone + ERP Monitoring | Open draft |
| [#923](https://github.com/jupiteronlinebd-oss/isp-erp/pull/923) | Public Billing Mask / Expired PPPoE Portal | Open draft |
| [#924](https://github.com/jupiteronlinebd-oss/isp-erp/pull/924) | Session resilience | Open draft |
| [#925](https://github.com/jupiteronlinebd-oss/isp-erp/pull/925) | BTRC local retention / disk limits | Open draft |
| [#926](https://github.com/jupiteronlinebd-oss/isp-erp/pull/926) | Automatic billing / grace / proration | Open draft |
| [#927](https://github.com/jupiteronlinebd-oss/isp-erp/pull/927) | White-label mobile presentation / version policy | Open draft |
| [#928](https://github.com/jupiteronlinebd-oss/isp-erp/pull/928) | Multi-OLT health | Open draft |
| [#929](https://github.com/jupiteronlinebd-oss/isp-erp/pull/929) | Upstream failover | Open draft |
| [#930](https://github.com/jupiteronlinebd-oss/isp-erp/pull/930) | POP/reseller wallets | Open draft |
| [#931](https://github.com/jupiteronlinebd-oss/isp-erp/pull/931) | Inventory/POS | Open draft |
| [#932](https://github.com/jupiteronlinebd-oss/isp-erp/pull/932) | Field technician dispatch / customer OTP | Open draft |
| [#933](https://github.com/jupiteronlinebd-oss/isp-erp/pull/933) | Shared kiosk multiple shifts | Open draft |
| [#934](https://github.com/jupiteronlinebd-oss/isp-erp/pull/934) | Double-entry journal / VAT workpaper | Open draft |
| [#935](https://github.com/jupiteronlinebd-oss/isp-erp/pull/935) | SaaS licensing / renewals / limits | Open draft |
| [#936](https://github.com/jupiteronlinebd-oss/isp-erp/pull/936) | Disaster recovery / encrypted backups | Open draft |
| [#937](https://github.com/jupiteronlinebd-oss/isp-erp/pull/937) | Module integration / staff grace | Open draft |
| [#938](https://github.com/jupiteronlinebd-oss/isp-erp/pull/938) | Enterprise branch / settlement / wallet controls | Open draft |
| [#939](https://github.com/jupiteronlinebd-oss/isp-erp/pull/939) | Multi-format client import | Merged |
| [#940](https://github.com/jupiteronlinebd-oss/isp-erp/pull/940) | Master dashboard / navigation / web-only releases | Merged |
| [#941](https://github.com/jupiteronlinebd-oss/isp-erp/pull/941) | Network device workspace / discovery | Merged |
| [#942](https://github.com/jupiteronlinebd-oss/isp-erp/pull/942) | Network release checks | Merged |
| [#943](https://github.com/jupiteronlinebd-oss/isp-erp/pull/943) | Router cards / modal browser verification | Merged |
| [#944](https://github.com/jupiteronlinebd-oss/isp-erp/pull/944) | MikroTik navigation | Open draft |
| [#945](https://github.com/jupiteronlinebd-oss/isp-erp/pull/945) | OLT/Switch inspector | Merged |
| [#946](https://github.com/jupiteronlinebd-oss/isp-erp/pull/946) | Vendor MIB templates | Merged |
| [#947](https://github.com/jupiteronlinebd-oss/isp-erp/pull/947) | First billing / reactivation | Open draft |
| [#948](https://github.com/jupiteronlinebd-oss/isp-erp/pull/948) | Remove JOS AI sidebar entries | Merged |
| [#949](https://github.com/jupiteronlinebd-oss/isp-erp/pull/949) | SNMP write-denial policy | Open draft |
| [#950](https://github.com/jupiteronlinebd-oss/isp-erp/pull/950) | Collector profiles / network navigation | Open |
| [#951](https://github.com/jupiteronlinebd-oss/isp-erp/pull/951) | Cancel import preview | Open draft |
| [#952](https://github.com/jupiteronlinebd-oss/isp-erp/pull/952) | Phase-2 completion: backup authentication, Turbo rate fingerprints, remaining integrations and local verification | Open — ready for review |
<!-- PR-INVENTORY-END -->

**মোট ৩৩টি PR: ৮টি merged, ২৩টি open draft এবং ২টি open ready-for-review (#950, #952)।** এই completion-এর PR [#952](https://github.com/jupiteronlinebd-oss/isp-erp/pull/952); implementation commit `f04fdc865a00458a9a4a164f1e5c0d781170405a`। রিপোর্টের metadata commit code পরিবর্তন করে না। বিস্তারিত head SHA, branch ও merge metadata: [PR inventory JSON](enterprise-phase2-pr-inventory.json)।

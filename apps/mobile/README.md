# JupiterBD ERP Mobile

Expo SDK 57 universal app (Android, iOS, and web/PWA) connected to the existing ERP origin. Staff permissions are read from the ERP session endpoint; native bearer tokens are stored in `expo-secure-store`. The PWA uses the existing same-origin session and its service worker only caches the application shell, never ERP API responses or customer data.

## Current implemented flows

- Staff and customer sign-in against the existing ERP endpoints.
- Staff identity and permission retrieval; UI module visibility follows those permissions.
- Customer connection, own invoices, usage history, PPPoE session history, support ticket history, and ticket creation through a client-session-scoped API.
- Staff attendance view and check-in/out/break punches with a fresh front-camera selfie and GPS, submitted to the existing attendance endpoint for server-side validation.
- English/Bangla toggle on the sign-in and home screens.
- Installable static PWA at `/mobile-app/`, linked from the staff ERP sidebar (for permissioned staff) and client portal/login. Android browsers offer an install prompt; iPhone/iPad users get Add to Home Screen instructions.

## ERP-managed native menu (staged integration)

The **existing** ERP **Settings → ERP Customizer → Navigation** is the source of menu order, bilingual labels and visibility. The staff-authenticated read-only `GET /api/mobile/menu` projects published routes onto an explicit allowlist of native screens. Hidden menu parents hide native children. Published `ui.resource.menu.*.view` capabilities, staff permissions, and the existing native action permission checks all remain enforced; a menu edit never grants API permissions or exposes arbitrary URLs.

On the integrated Android candidate, allowed menu changes refresh on sign-in, app foreground and every 60 seconds while foregrounded. Empty/unconfigured published navigation retains the existing native defaults. For a configured ERP navigation, Home and Menu stay fixed in the bottom bar; the first three *permitted* published native destinations appear between them and the rest live in the drawer. Quick Actions follow the same published order. The presentation cache is reset when the signed-in actor changes. The app retains its last verified menu through transient configuration failures; it cannot obtain extra server privileges from that cache. Use the **existing** ERP Customizer draft/preview/publish approval process, not a second mobile menu table or unauthenticated configuration endpoint.

This slice does **not** activate cross-ISP tenant selection, arbitrary new native screens, or Android OS/app-store branding changes; these require separate reviewed implementation and (for native changes) a signed app update. The new menu code is not a verified APK until exact-head CI and device acceptance succeed.

## Build

From the repository root:

```sh
npm run build:mobile
```

This runs lint, TypeScript checking, Expo static web export, and copies the generated static app to `build/client/mobile-app`. The production build and deploy scripts package the app after the ERP build so Vite does not remove those files. The installed PWA is available at `https://erp.jupiterbd.net/mobile-app/`.

An Android production APK has been built and is available without ERP login at `https://erp.jupiterbd.net/mobile-app/android.apk`. It is served from a private Cloudflare R2 bucket through an explicit download route; the APK source code is not exposed by that URL. Current release SHA-256: `FD5F8557460AFE1637C926A2BC8B370A87E6D1232A942890BBE0D11D202FC0CE`.

## Native release profiles

`eas.json` defines an Android production APK and iOS App Store/TestFlight build, plus internal preview builds. The Expo project is linked and Android signing is managed by EAS. Android-only distribution is configured for now; iOS release requires Apple Developer setup and a separate release.

## Production integrations not yet available

The mobile app is not a complete implementation of the requested product specification. Do not represent these as active until their backend/provider work is implemented and verified:

- Branch-scoped client directory, ticket queue, customer onboarding/e-KYC submission, and customer self-service APIs.
- Secure offline business data cache and conflict-safe encrypted sync queue. No customer or ticket data is cached offline.
- OCR provider, QR/MAC scanning flow, KYC document upload/storage API, and application approval workflow.
- Field cash collection limits, receipt delivery, and maker-checker approvals.
- Verified bKash/Nagad payment provider credentials and signed callback verification. The current ERP deliberately disables online payment confirmation.
- OTP delivery/provider, push notification credentials, and device registration.
- Staff GPS map/route history and customer emergency-grace/package-request APIs.
- Native biometric session lock and tested Android/iOS release builds.

Do not add secrets to this project or commit local `.env` files. Configure provider secrets through the appropriate Cloudflare or EAS secret settings after the backend integration is ready.

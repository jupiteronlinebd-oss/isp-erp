# JupiterBD ERP Mobile

Expo SDK 57 universal app (Android, iOS, and web/PWA) connected to the existing ERP origin. Staff permissions are read from the ERP session endpoint; native bearer tokens are stored in `expo-secure-store`. The PWA uses the existing same-origin session and its service worker only caches the application shell, never ERP API responses or customer data.

## Current implemented flows

- Staff and customer sign-in against the existing ERP endpoints.
- Staff identity and permission retrieval; UI module visibility follows those permissions.
- Customer connection, own invoices, usage history, PPPoE session history, support ticket history, and ticket creation through a client-session-scoped API.
- Staff attendance view and check-in/out/break punches with a fresh front-camera selfie and GPS, submitted to the existing attendance endpoint for server-side validation.
- English/Bangla toggle on the sign-in and home screens.
- Installable static PWA at `/mobile-app/`, linked from the staff ERP sidebar (for permissioned staff) and client portal/login. Android browsers offer an install prompt; iPhone/iPad users get Add to Home Screen instructions.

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

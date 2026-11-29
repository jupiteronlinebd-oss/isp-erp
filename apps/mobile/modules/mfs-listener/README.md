# Android MFS receipt capture (private admin only)

The Expo project's native `android/` directory is generated and ignored; the
maintained Android source is this local Expo module's `android/` directory.
The config plugin opts in only for the `private-admin` Android build profile
with **both** `ENABLE_MFS_SMS_LISTENER=true` and
`EXPO_PUBLIC_ENABLE_MFS_SMS_LISTENER=true`. The production/Play profile
explicitly removes restricted SMS permissions and all listener components.
Do not submit the private admin APK to Google Play.

Set the ERP origin through `EXPO_PUBLIC_ERP_ORIGIN` as an explicit HTTPS
origin. Enroll from **Payment Settings** after explicit consent. The ERP must
approve that device, enable sandbox review intake and return an assigned
enabled receiver. On the same screen choose the receiver, provide its
one-time webhook secret, consent to the selected capture sources, and grant
the relevant Android OS permission. Disable capture or revoke the device
to stop it; local enablement also expires after 12 hours or is cleared on
logout. The device posts only structured receipt evidence, never raw SMS,
notifications, OTP/PIN or an instruction to mark a bill paid.

Optional provider notification access is fail-closed. It needs an approved
private build provisioning variable `MFS_TRUSTED_NOTIFICATION_PACKAGES`
which is a JSON object keyed by the exact provider Android package name;
each value has a lowercase SHA-256 signing certificate digest (`sha256`)
and the associated ERP `provider` identifier. Verify pins independently
from an official provider distribution before adding them; do not guess or
derive them from a notification display name. Android also requires the
operator to grant notification listener access. The app checks package
identity and its signature before reading the notification body. With no
provisioned package it will not capture notifications.

Run `node scripts/test-mfs-manifest-policy.cjs` for the policy matrix.
After **separate clean Expo Android prebuilds** for Play and private, use
Gradle's release manifest merge and Kotlin compile tasks, and run
`node scripts/verify-mfs-merged-manifest.cjs <merged-manifest-file> play`
(or `private-admin`) against each actual merged manifest. Do not treat the
policy matrix as a substitute for Gradle or handset acceptance.

References: [Expo autolinking](https://docs.expo.dev/modules/autolinking/),
[Android manifest merging](https://developer.android.com/studio/build/manage-manifests),
[Android notification listener](https://developer.android.com/reference/android/service/notification/NotificationListenerService),
[Android SMS broadcasts](https://developer.android.com/reference/android/provider/Telephony.Sms.Intents),
[Google Play restricted permissions](https://support.google.com/googleplay/android-developer/answer/16558241).

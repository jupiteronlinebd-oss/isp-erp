#!/usr/bin/env bash
# Do not provision implicitly. The SDK and its official API35 image must already be available.
set -euo pipefail
fail() { printf 'Android QA preflight: %s\n' "$*" >&2; exit 1; }
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-/usr/local/lib/android/sdk}}
[[ $(uname -m) = x86_64 ]] || fail 'requires x86_64 host'
[[ -c /dev/kvm && -r /dev/kvm && -w /dev/kvm ]] || fail '/dev/kvm is absent or inaccessible'
[[ -d "$sdk/cmdline-tools" ]] || fail "command-line tools not installed at $sdk/cmdline-tools"
sdkmanager=$(find -L "$sdk/cmdline-tools" -type f -name sdkmanager -executable | sort -V | tail -1)
[[ -n $sdkmanager ]] || fail 'executable sdkmanager is missing'
avdmanager="$(dirname "$sdkmanager")/avdmanager"
[[ -x $avdmanager ]] || fail 'executable avdmanager is missing'
[[ -x $sdk/emulator/emulator ]] || fail 'official emulator executable is missing'
[[ -x $sdk/platform-tools/adb ]] || fail 'adb executable is missing'
qemu="$sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64"
[[ -x $qemu ]] || fail 'official x86_64 QEMU executable is missing'
# Match the emulator wrapper's paired SDK library directories, not ambient LD_LIBRARY_PATH.
dependencies=$(LC_ALL=C LD_LIBRARY_PATH="$sdk/emulator/lib64:$sdk/emulator/lib64/qt/lib" ldd "$qemu") || fail 'QEMU host dependency inspection failed'
missing=$(printf '%s\n' "$dependencies" | awk '/=> not found/ {print $1}')
[[ -z $missing ]] || fail "missing QEMU host libraries: $missing"
"$sdk/emulator/emulator" -version
"$sdk/emulator/emulator" -accel-check || fail 'emulator acceleration is not usable'
"$sdk/platform-tools/adb" version
image='system-images;android-35;google_apis;x86_64'
image_dir="$sdk/system-images/android-35/google_apis/x86_64"
[[ -s $image_dir/source.properties && -s $image_dir/system.img ]] || fail "official $image package/image is not installed"
grep -q '^AndroidVersion.ApiLevel[[:space:]]*=[[:space:]]*35[[:space:]]*$' "$image_dir/source.properties" || fail 'SDK image metadata is not API 35'
grep -q '^SystemImage.Abi[[:space:]]*=[[:space:]]*x86_64[[:space:]]*$' "$image_dir/source.properties" || fail 'SDK image metadata is not x86_64'
grep -q '^SystemImage.TagId[[:space:]]*=[[:space:]]*google_apis[[:space:]]*$' "$image_dir/source.properties" || fail 'SDK image metadata is not Google APIs' 
printf 'no\n' | "$avdmanager" create avd --force --name jupiter-qa --package "$image" --device pixel_6

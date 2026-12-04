#!/usr/bin/env bash
# Builds a release APK (JS bundled) and installs it with adb on the connected Android device.
set -euo pipefail
cd "$(dirname "$0")/.."
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8  # CocoaPods needs a UTF-8 locale
if [ -f .env.local ]; then set -a; . ./.env.local; set +a; fi
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
ADB="$ANDROID_HOME/platform-tools/adb"; command -v adb >/dev/null && ADB=adb
node scripts/patch-deps.mjs
npx expo prebuild -p android --clean
(cd android && ./gradlew assembleRelease)
APK=android/app/build/outputs/apk/release/app-release.apk
echo "→ Instalando $APK"
"$ADB" install -r "$APK"

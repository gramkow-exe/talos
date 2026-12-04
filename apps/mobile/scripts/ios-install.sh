#!/usr/bin/env bash
# Builds a Release (JS bundled into the app, no Metro needed) and installs it on a USB/Wi-Fi paired iPhone.
#   npm run ios:install                          # first available paired iPhone
#   npm run ios:install -- --device "iPhone do Igor"
#
# Signing is automatic with -allowProvisioningUpdates, so Xcode creates the App ID (with Push) and the
# development profile on its own. Needs an Apple account of APPLE_TEAM_ID signed in to
# Xcode → Settings → Accounts. Nothing is published: it is a development build for registered devices.
set -euo pipefail
cd "$(dirname "$0")/.."
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8  # CocoaPods needs a UTF-8 locale
if [ -f .env.local ]; then set -a; . ./.env.local; set +a; fi
if [ -z "${APPLE_TEAM_ID:-}" ]; then
  echo "✗ Defina APPLE_TEAM_ID em apps/mobile/.env.local (veja apps/mobile/.env.example)." >&2
  exit 1
fi

DEVICE_NAME=""
while [ $# -gt 0 ]; do case "$1" in --device) DEVICE_NAME="${2:-}"; shift 2 ;; *) shift ;; esac; done

# Resolve the device (name → CoreDevice identifier) with devicectl.
DEVJSON="$(mktemp)"; trap 'rm -f "$DEVJSON"' EXIT
xcrun devicectl list devices --json-output "$DEVJSON" >/dev/null 2>&1 || true
read -r DEVICE_ID DEVICE_UDID DEVICE_LABEL < <(node -e '
  const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).result?.devices ?? [];
  const want = process.argv[2];
  const ok = d.filter((x) => x.hardwareProperties?.platform === "iOS" && x.connectionProperties?.pairingState === "paired");
  const pick = want ? ok.find((x) => x.deviceProperties?.name === want) : ok.find((x) => x.connectionProperties?.tunnelState !== "unavailable") ?? ok[0];
  if (pick) console.log(pick.identifier, pick.hardwareProperties.udid, JSON.stringify(pick.deviceProperties.name));
' "$DEVJSON" "$DEVICE_NAME" 2>/dev/null || true)
if [ -z "${DEVICE_ID:-}" ]; then
  echo "✗ Nenhum iPhone pareado encontrado${DEVICE_NAME:+ com o nome \"$DEVICE_NAME\"}. Conecte pelo cabo, desbloqueie e confie neste Mac." >&2
  exit 1
fi
echo "→ Team ${APPLE_TEAM_ID} · bundle ${IOS_BUNDLE_ID:-com.talos.app} · aparelho ${DEVICE_LABEL}"

node scripts/patch-deps.mjs
npx expo prebuild -p ios --clean

echo "→ Compilando (Release)…"
LOG="$(pwd)/.expo/xcodebuild-device.log"; mkdir -p .expo
if ! xcodebuild -workspace ios/Talos.xcworkspace -scheme Talos -configuration Release \
  -destination "id=${DEVICE_UDID}" -derivedDataPath ios/build \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
  DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic COMPILER_INDEX_STORE_ENABLE=NO \
  build > "$LOG" 2>&1; then
  grep -E "error:" "$LOG" | sort -u | head -10 >&2
  if grep -q "Unable to log in with account" "$LOG"; then
    echo "✗ O login da conta Apple no Xcode expirou: abra Xcode → Settings → Accounts, entre de novo e rode outra vez." >&2
  fi
  echo "  log completo: $LOG" >&2
  exit 1
fi

APP="$(ls -d ios/build/Build/Products/Release-iphoneos/*.app | head -1)"
echo "→ Instalando $APP"
xcrun devicectl device install app --device "$DEVICE_ID" "$APP"
BUNDLE="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Info.plist")"
xcrun devicectl device process launch --device "$DEVICE_ID" "$BUNDLE" >/dev/null 2>&1 || true
echo "✓ Talos instalado. Se o iPhone pedir: Ajustes → Geral → VPN e Gerenciamento de Dispositivos → confiar no desenvolvedor."

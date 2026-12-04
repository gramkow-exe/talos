#!/usr/bin/env bash
# Builds a Release (JS bundled into the app, no Metro needed) and installs it on a USB/Wi-Fi paired iPhone.
#   npm run ios:install                      # pick the device interactively
#   npm run ios:install -- --device "iPhone do Igor"
set -euo pipefail
cd "$(dirname "$0")/.."
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8  # CocoaPods needs a UTF-8 locale
if [ -f .env.local ]; then set -a; . ./.env.local; set +a; fi
if [ -z "${APPLE_TEAM_ID:-}" ]; then
  echo "✗ Defina APPLE_TEAM_ID em apps/mobile/.env.local (veja apps/mobile/.env.example)." >&2
  exit 1
fi
echo "→ Team ${APPLE_TEAM_ID} · bundle ${IOS_BUNDLE_ID:-com.talos.app}"
node scripts/patch-deps.mjs
npx expo prebuild -p ios --clean
ARGS=("$@")
if [ ${#ARGS[@]} -eq 0 ]; then ARGS=(--device); fi
npx expo run:ios "${ARGS[@]}" --configuration Release

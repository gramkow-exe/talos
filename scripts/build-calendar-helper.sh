#!/usr/bin/env bash
# Builds the EventKit helper used by the daemon for Apple Calendar sync:
#   packages/daemon/helpers/calendar/main.swift  →  build/TalosCalendar.app
#
#   bash scripts/build-calendar-helper.sh            # build/TalosCalendar.app
#   bash scripts/build-calendar-helper.sh --install  # also copies to ~/Library/Application Support/Talos/helpers
#
# Signing: ad-hoc by default (like the desktop app). With an ad-hoc signature macOS ties the Calendar
# permission to this exact build, so after rebuilding you may need to grant access again
# (talos calendar apple access). Set TALOS_SIGN_IDENTITY to keep the permission across builds.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
SRC="$ROOT/packages/daemon/helpers/calendar"
APP="$ROOT/build/TalosCalendar.app"

command -v swiftc >/dev/null 2>&1 || { echo "✗ swiftc não encontrado — instale o Xcode ou as Command Line Tools"; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
swiftc -O -swift-version 5 -target "$(uname -m)-apple-macos14.0" \
  -framework EventKit -framework AppKit \
  "$SRC/main.swift" -o "$TMP/TalosCalendar"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$TMP/TalosCalendar" "$APP/Contents/MacOS/TalosCalendar"
cp "$SRC/Info.plist" "$APP/Contents/Info.plist"
[ -f apps/desktop/src-tauri/icons/icon.icns ] && cp apps/desktop/src-tauri/icons/icon.icns "$APP/Contents/Resources/AppIcon.icns" && \
  /usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string AppIcon" "$APP/Contents/Info.plist" >/dev/null 2>&1 || true

IDENTITY="${TALOS_SIGN_IDENTITY:-$(cat .sign-identity 2>/dev/null || echo -)}"
if [ "$IDENTITY" = "-" ]; then
  codesign --force --sign - "$APP" >/dev/null
else
  codesign --force --options runtime --timestamp=none --sign "$IDENTITY" "$APP" >/dev/null
  echo "  assinado com: $IDENTITY"
fi
# Register with LaunchServices so `open` finds it.
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP" >/dev/null 2>&1 || true
echo "✓ $APP"

if [ "${1:-}" = "--install" ]; then
  DEST="${TALOS_DATA_DIR:-$HOME/Library/Application Support/Talos}/helpers"
  mkdir -p "$DEST"
  rm -rf "$DEST/TalosCalendar.app"
  cp -R "$APP" "$DEST/"
  echo "✓ instalado em $DEST/TalosCalendar.app"
fi

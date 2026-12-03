#!/usr/bin/env bash
# Builds apps/mac (SwiftPM) and wraps it into build/Talos.app
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
CONFIG="${CONFIG:-release}"

swift build --package-path apps/mac -c "$CONFIG" 2>&1 | grep -v "^\[" || true
BIN="$(swift build --package-path apps/mac -c "$CONFIG" --show-bin-path)/Talos"
[ -x "$BIN" ] || { echo "✗ build falhou"; exit 1; }

APP="$ROOT/build/Talos.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/Talos"
cp apps/mac/Info.plist "$APP/Contents/Info.plist"
[ -f apps/mac/AppIcon.icns ] && cp apps/mac/AppIcon.icns "$APP/Contents/Resources/"
[ -f apps/mac/logo.png ] && cp apps/mac/logo.png "$APP/Contents/Resources/Logo.png"
# Drawing editor (Excalidraw bundle, offline).
if [ ! -f packages/draw-web/dist/index.html ] || [ -n "$(find packages/draw-web/src packages/draw-web/index.html -newer packages/draw-web/dist/index.html 2>/dev/null)" ]; then
  npm run build -w @talos/draw-web >/dev/null 2>&1 || echo "⚠︎ build do editor de desenho falhou (rode: npm run build -w @talos/draw-web)"
fi
[ -f packages/draw-web/dist/index.html ] && cp -R packages/draw-web/dist "$APP/Contents/Resources/draw"
# Signing: ad-hoc by default. macOS only allows the app's own notifications (with Approve/Reject
# buttons) for builds signed with a real identity — set TALOS_SIGN_IDENTITY (see: security find-identity -p codesigning).
# Without it, Talos falls back to plain system notifications.
IDENTITY="${TALOS_SIGN_IDENTITY:-$(cat apps/mac/.sign-identity 2>/dev/null || echo -)}"
if [ "$IDENTITY" = "-" ]; then
  codesign --force --deep --sign - --entitlements apps/mac/Talos.entitlements "$APP" >/dev/null
else
  codesign --force --deep --options runtime --timestamp=none --sign "$IDENTITY" --entitlements apps/mac/Talos.entitlements "$APP" >/dev/null
fi
[ "$IDENTITY" != "-" ] && echo "  assinado com: $IDENTITY"
echo "✓ $APP"

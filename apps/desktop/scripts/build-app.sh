#!/bin/zsh
# Builds Talos.app signed with a stable identity, so macOS keeps its permissions (microphone, screen
# recording, automation) from one build to the next. An ad-hoc signature changes with every build and
# makes macOS forget them. Uses $APPLE_SIGNING_IDENTITY, or the first Apple Development / Developer ID
# certificate in the keychain; with none, falls back to ad-hoc.
set -e
if [[ -z "$APPLE_SIGNING_IDENTITY" ]]; then
  id=$(security find-identity -v -p codesigning | grep -E '"(Apple Development|Developer ID Application):' | head -1 | awk '{print $2}')
  [[ -n "$id" ]] && export APPLE_SIGNING_IDENTITY="$id"
fi
echo "assinatura: ${APPLE_SIGNING_IDENTITY:-ad-hoc}"
exec npx tauri build --bundles app "$@"

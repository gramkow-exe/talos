#!/usr/bin/env bash
# Talos setup — run on any Mac after cloning: `npm run setup`
#
# Optional env:
#   TALOS_SKIP_BROWSER=1   skip Playwright
#   TALOS_SKIP_APP=1       skip building/installing the desktop app (Tauri)
#   TALOS_SKIP_WHISPER=1   skip the transcription model download
#   TALOS_SKIP_CALENDAR=1  skip the Apple Calendar helper
#   TALOS_WHISPER_MODEL=small|medium|large-v3-turbo (default: small)
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
DATA_DIR="${TALOS_DATA_DIR:-$HOME/Library/Application Support/Talos}"
ok()   { echo "  ✓ $*"; }
warn() { echo "  ⚠ $*"; }
step() { echo; echo "▶ $*"; }

if [ "$(id -u)" -eq 0 ]; then
  echo "✗ Não rode o setup com sudo: o daemon é um LaunchAgent do seu usuário e os arquivos ficariam do root."
  echo "  Rode: npm run setup"
  exit 1
fi

echo "▶ Talos setup em $ROOT"

# ── pré-requisitos ──────────────────────────────────────────────────────
step "Verificando pré-requisitos"
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [ "$NODE_MAJOR" -lt 24 ]; then
  echo "✗ Node 24+ é necessário (atual: $(node -v 2>/dev/null || echo 'nenhum')). Ex.: brew install node@24 ou nvm install 24"; exit 1
fi
ok "Node $(node -v)"

if xcode-select -p >/dev/null 2>&1 && command -v swiftc >/dev/null 2>&1; then ok "Xcode / Swift"
else warn "Xcode não encontrado — instale pela App Store (necessário para o app e para o iPhone)"; fi

if [ "${TALOS_SKIP_APP:-}" != "1" ] && ! command -v cargo >/dev/null 2>&1; then
  [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
fi
if [ "${TALOS_SKIP_APP:-}" != "1" ] && ! command -v cargo >/dev/null 2>&1; then
  echo "  Rust não encontrado — instalando via rustup (necessário para o app desktop)"
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
  . "$HOME/.cargo/env"
fi
command -v cargo >/dev/null 2>&1 && ok "Rust $(rustc --version | cut -d' ' -f2)"

if command -v tailscale >/dev/null 2>&1 || [ -d /Applications/Tailscale.app ]; then ok "Tailscale (acesso do iPhone fora de casa)"
else warn "Tailscale não instalado — opcional, para o iPhone sincronizar fora da rede local: https://tailscale.com/download"; fi

if command -v whisper-cli >/dev/null 2>&1 || command -v whisper-cpp >/dev/null 2>&1; then ok "whisper.cpp"
else warn "whisper.cpp não instalado — para transcrever áudios: brew install whisper-cpp"; fi

# ── dependências ────────────────────────────────────────────────────────
step "Instalando dependências (npm)"
npm install --no-fund --no-audit

if [ "${TALOS_SKIP_BROWSER:-}" != "1" ]; then
  step "Instalando Playwright (automação de navegador; usa o Google Chrome instalado)"
  npm run browser:setup --silent || warn "Playwright não instalado — rode depois: npm run browser:setup"
fi

# ── modelo de transcrição ───────────────────────────────────────────────
if [ "${TALOS_SKIP_WHISPER:-}" != "1" ]; then
  MODEL="${TALOS_WHISPER_MODEL:-small}"
  mkdir -p "$DATA_DIR/models"
  if ls "$DATA_DIR/models"/ggml-*.bin >/dev/null 2>&1; then ok "modelo whisper já presente"
  else
    step "Baixando modelo whisper ($MODEL) para $DATA_DIR/models"
    curl -fL --progress-bar -o "$DATA_DIR/models/ggml-$MODEL.bin.part" \
      "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$MODEL.bin" \
      && mv "$DATA_DIR/models/ggml-$MODEL.bin.part" "$DATA_DIR/models/ggml-$MODEL.bin" \
      || { rm -f "$DATA_DIR/models/ggml-$MODEL.bin.part"; warn "download falhou — transcrição desativada até haver um modelo"; }
  fi
fi

# ── helper do Apple Calendar ────────────────────────────────────────────
if [ "${TALOS_SKIP_CALENDAR:-}" != "1" ] && command -v swiftc >/dev/null 2>&1; then
  step "Compilando o helper do Apple Calendar (EventKit)"
  bash scripts/build-calendar-helper.sh --install || warn "helper do calendário não compilado"
fi

# ── daemon ──────────────────────────────────────────────────────────────
step "Instalando o daemon (inicia junto com o Mac)"
node --disable-warning=ExperimentalWarning packages/daemon/src/cli.ts service install

# ── app desktop ─────────────────────────────────────────────────────────
if [ "${TALOS_SKIP_APP:-}" != "1" ] && command -v cargo >/dev/null 2>&1 && command -v swiftc >/dev/null 2>&1; then
  step "Compilando o app desktop (Tauri) — a primeira vez leva alguns minutos"
  # A stable signing identity keeps macOS permissions (mic, calendar) across rebuilds.
  IDENTITY="${TALOS_SIGN_IDENTITY:-$(cat .sign-identity 2>/dev/null || true)}"
  [ -n "$IDENTITY" ] && export APPLE_SIGNING_IDENTITY="$IDENTITY"
  npm run app:build -w @talos/desktop
  APP="apps/desktop/src-tauri/target/release/bundle/macos/Talos.app"
  if [ -d "$APP" ]; then
    osascript -e 'quit app "Talos"' >/dev/null 2>&1 || true
    rm -rf /Applications/Talos.app && cp -R "$APP" /Applications/
    ok "instalado em /Applications/Talos.app"
  else warn "bundle não encontrado em $APP"; fi
fi

echo
echo "✓ Pronto."
echo "  • Abra o app:            open /Applications/Talos.app   (atalho global: ⌥Espaço)"
echo "  • iPhone (cabo):         cp apps/mobile/.env.example apps/mobile/.env.local  # preencha"
echo "                           npm run ios:install"
echo "  • Android (adb):         npm run android:install"
echo "  • Parear um celular:     Talos → Ajustes → Aparelhos → Parear (QR)"
echo "  • Calendários:           Talos → Ajustes → Calendários"
echo "  • CLI:                   npm run talos -- help"

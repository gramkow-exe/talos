#!/usr/bin/env bash
# Talos setup — run on any Mac after cloning: `npm run setup`
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"

echo "▶ Talos setup em $ROOT"

NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [ "$NODE_MAJOR" -lt 24 ]; then
  echo "✗ Node 24+ é necessário (atual: $(node -v 2>/dev/null || echo 'nenhum')). Ex.: nvm install 24"; exit 1
fi

echo "▶ Instalando dependências"
npm install --no-fund --no-audit

if [ "${TALOS_SKIP_BROWSER:-}" != "1" ]; then
  echo "▶ Instalando Playwright (automação de navegador; usa o Google Chrome instalado)"
  npm run browser:setup --silent || echo "⚠ Playwright não instalado — rode depois: npm run browser:setup"
fi

echo "▶ Instalando o daemon (inicia junto com o Mac)"
node --disable-warning=ExperimentalWarning packages/daemon/src/cli.ts service install

if command -v swift >/dev/null 2>&1 && [ "${TALOS_SKIP_APP:-}" != "1" ]; then
  echo "▶ Compilando o app (Talos.app)"
  bash scripts/build-mac.sh
  echo "  Para instalar: cp -R build/Talos.app /Applications/ && open /Applications/Talos.app"
else
  echo "⚠ swift não encontrado — instale o Xcode para compilar o app"
fi

echo
echo "✓ Pronto. Fluxos de workspace/ são importados automaticamente na primeira execução."
echo "  CLI: npm run talos -- help"

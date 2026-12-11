# Talos

Tarefas, notas, calendário, áudio e **agentes locais** — o Mac é o servidor, o desktop (Mac/Windows) e o celular (iPhone/Android) trabalham **offline** e sincronizam quando alcançam o Mac.

- **Daemon `talosd`** (Node 24, launchd): banco SQLite, sync, lembretes, transcrição (whisper.cpp), calendários Apple/Google e o motor de agentes/fluxos.
- **App desktop** (`apps/desktop`, Tauri 2 + React): Hoje, Próximos, Inbox, Calendário, Hábitos, Notas em blocos, Launcher (⌥Espaço), painel de IA, agentes, fluxos, chats. No Mac usa vidro/vibrancy nativo, semáforos na sidebar, NSPanel, barra de menu, Touch ID, Quick Look, háptica e menus nativos (Swift via `src-tauri/swift`).
- **App celular** (`apps/mobile`, Expo nativo): réplica SQLite local + fila de envio; instalado por cabo, sem App Store e sem servidor Expo.
- **Replicável**: clone → `npm run setup` em outro Mac; `npm run ios:install` em outro iPhone; parear pelo QR.

## Plataformas

| Parte | macOS | Windows | Linux |
|---|---|---|---|
| Daemon `talosd` (servidor, banco, sync, agentes) | ✅ suportado (LaunchAgent) | ⚠️ experimental, só em primeiro plano | ⚠️ experimental, só em primeiro plano |
| App desktop (Tauri) | ✅ com recursos nativos (vidro, NSPanel, Touch ID…) | ✅ compila (sem os recursos exclusivos do Mac) | ⚠️ compila, não testado |
| App celular | iPhone: build feito no Mac · Android: Mac, Windows ou Linux | Android | Android |

O daemon usa o Keychain (`security`), o launchd, o helper EventKit e `osascript`. Fora do Mac ele sobe com `npm start`, mas segredos de integrações, o calendário Apple, as notificações nativas e o `service install` não funcionam.

Pré-requisitos comuns: **Node 24+** e **git**. Para o app desktop: **Rust** (stable, via [rustup](https://rustup.rs)) e as [dependências do Tauri 2](https://tauri.app/start/prerequisites/) para o seu sistema.

## macOS (instalação completa)

Pré-requisitos: **Node 24+** (`brew install node@24`) e **Xcode** (App Store). O setup instala o Rust se ele não estiver presente.

```bash
git clone https://github.com/gramkow-exe/talos.git && cd talos
npm run setup
```

O setup instala as dependências e o Playwright, baixa o modelo de transcrição para `~/Library/Application Support/Talos/models`, compila o helper do Apple Calendar, instala o daemon como LaunchAgent e compila/instala `/Applications/Talos.app`. Recomendado: `brew install whisper-cpp` (transcrição) e [Tailscale](https://tailscale.com/download) (celular fora de casa). Variáveis opcionais em [.env.example](.env.example).

Passos separados, se você não quiser o setup completo:

```bash
npm install
npm run talos -- service install   # daemon como LaunchAgent (ou: npm run dev, em primeiro plano)
npm run calendar:helper            # helper do Apple Calendar (precisa do Xcode)
npm run desktop:build              # gera apps/desktop/src-tauri/target/release/bundle/macos/Talos.app
```

Para manter as permissões do macOS (microfone, calendário) entre builds, assine sempre com a mesma identidade: `TALOS_SIGN_IDENTITY="Apple Development: …"` ou grave-a em `.sign-identity`.

## Windows

Pré-requisitos: [Node 24+](https://nodejs.org), [Rust](https://rustup.rs) (toolchain MSVC), **Visual Studio Build Tools** com "Desenvolvimento para desktop com C++" e o **WebView2** (já vem no Windows 10/11 atualizados). Use o PowerShell ou o Git Bash.

```powershell
git clone https://github.com/gramkow-exe/talos.git; cd talos
npm install

# app desktop em modo dev (hot reload)
npm run desktop:app

# instalador .exe (NSIS) em apps\desktop\src-tauri\target\release\bundle\nsis\
npm run tauri -w @talos/desktop -- build --bundles nsis
```

O app procura o daemon em `http://127.0.0.1:7777` e lê o token em `%APPDATA%\Talos\token`. Para apontar para outro endereço, defina `TALOS_URL` (e `TALOS_PORT`/`TALOS_DATA_DIR`, se precisar) antes de abrir o app.

Daemon local (experimental):

```powershell
$env:TALOS_DATA_DIR = "$env:APPDATA\Talos"
npm run dev
```

## Linux

Pré-requisitos (Debian/Ubuntu; em outras distros, veja os [pré-requisitos do Tauri](https://tauri.app/start/prerequisites/#linux)):

```bash
sudo apt install build-essential curl wget file libssl-dev libxdo-dev \
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

```bash
git clone https://github.com/gramkow-exe/talos.git && cd talos
npm install
npm run desktop:app                                              # dev
npm run tauri -w @talos/desktop -- build --bundles deb,appimage  # pacotes em .../bundle/deb e .../bundle/appimage
```

O app lê o token em `~/.local/share/Talos/token`. Daemon local (experimental): `TALOS_DATA_DIR=~/.local/share/Talos npm run dev`.

### Trazer os dados de outro Mac

```bash
npm run talos -- backup --label mudanca      # no Mac antigo → copie a pasta gerada
npm run talos -- restore <pasta-do-backup>   # no Mac novo (salva o banco atual antes)
```

Backups automáticos diários ficam em `~/Library/Application Support/Talos/backups` (14 diários + 8 semanais), sempre também antes de qualquer migração.

## iPhone (por cabo, sem App Store — precisa de um Mac com Xcode)

```bash
cp apps/mobile/.env.example apps/mobile/.env.local   # APPLE_TEAM_ID e IOS_BUNDLE_ID
npm run ios:install                                  # iPhone conectado e em Modo Desenvolvedor
```

Gera um build Release com o JS embutido e instala direto. Com um time pago o app vale 1 ano; com Apple ID gratuito, 7 dias (rode de novo). Na primeira abertura: Ajustes → Geral → VPN e Gerenciamento de Dispositivos → confiar no desenvolvedor.

**Android** (Mac, Windows ou Linux): instale o [Android Studio](https://developer.android.com/studio) (SDK + JDK 17), defina `ANDROID_HOME` e ligue a depuração USB no aparelho. Depois rode `npm run android:install` (gera o APK e instala via `adb`; no Windows, rode pelo Git Bash ou WSL, porque o script é bash).

### Parear e sincronizar

No desktop: **Ajustes → Aparelhos → Parear** e leia o QR com o app do celular. O celular guarda tudo localmente, funciona sem o Mac e envia as mudanças quando o alcança — na mesma rede (porta 7779) ou de qualquer lugar via Tailscale (**Ajustes → Acesso do celular**). Aparelhos podem ser revogados ali mesmo. Lembretes viram notificações locais no celular (funcionam com o Mac desligado); no Mac saem como notificação e, opcionalmente, pelo ntfy.

## Calendários

**Ajustes → Calendários** no desktop (ou `npm run talos -- calendar …`):

- **Apple/iCloud:** "Permitir acesso" (o helper `TalosCalendar.app` pede a permissão do macOS).
- **Google:** crie um OAuth Client ID (tipo *Desktop*) no Google Cloud Console, cole ID e segredo, e clique em "Conectar conta". O link do Meet vira o botão **Entrar na reunião**.

Sync bidirecional a cada poucos minutos; eventos recorrentes externos são importados como ocorrências.

## Conceitos

| | |
|---|---|
| **Lista** | Categoria de tarefas (Inbox é a lista do sistema). Tarefas têm subtarefas, prioridade, data/hora, recorrência, tags, lembretes e podem ser hábitos. |
| **Nota** | Blocos estilo Notion (texto, títulos, listas, tarefas reais, toggle, callout, código, imagem, áudio com transcrição, desenho). Pastas em árvore, tags, favoritos, backlinks. |
| **Agente** | Prompt + IA + skills + gatilhos + aprovação + saídas. Compilado em fluxo na hora de executar. |
| **Fluxo** | Grafo de nós: gatilhos → ações → lógica → humano → saída (editor visual no desktop). |
| **Prompt / Skill** | Biblioteca de prompts reutilizáveis / instruções anexadas aos nós de IA. |
| **Integração** | Claude Code, Cursor Agent, Grok, HTTP, GitHub, Slack, Linear. Segredos no Keychain. |

Captura rápida em linguagem natural (Launcher, Inbox, celular): `Ligar contador amanhã 15h #fiscal @NF !!`, `Reunião sex 10h por 1h`, `Beber água todo dia`.

**Gatilhos:** manual, agendamento (cron + execuções perdidas), webhook, arquivo/pasta, sistema, outro fluxo, GitHub, Slack, Linear, polling HTTP. **Nós:** IA, navegador (Playwright), HTTP, Shell, AppleScript, Atalhos, lógica (If/Switch/Loop/Merge…), aprovação, formulário, notificação, Slack, e-mail. Templates: `{{trigger.campo}}`, `{{steps.Nome.text}}`, `{{vars.x}}`.

**Webhooks na rede local:** `http://<seu-mac>.local:7778/hooks/<fluxo>/<nó>?key=…` (só `/hooks` e `/health`). A API de gerenciamento fica só em `127.0.0.1:7777`.

## CLI

```bash
npm run talos -- help
npm run talos -- service install|uninstall|restart|status|logs
npm run talos -- tasks today | task add "Pagar boleto amanhã 9h" | remind "Ligar" --at "sex 17h"
npm run talos -- flows | runs | run "<nome>" '{"json":"opcional"}'
npm run talos -- export | import      # workspace/: agents/ flows/ prompts/ skills/ integrations/ (sem segredos)
npm run talos -- backup | restore <pasta> | pair | devices | remote | calendar status
npm run talos -- doctor
```

## Estrutura

```
apps/desktop/        Tauri 2 + React 19 + Vite (Mac e Windows)
  src/               telas, réplica em memória (store.ts), editor de blocos, launcher, tray
  src-tauri/         Rust: janelas, tray, atalho global, menus, deep link talos://
  src-tauri/swift/   Swift (swift-rs): vidro, semáforos, NSPanel, háptica, Quick Look, Touch ID, Dock
apps/mobile/         Expo (iOS/Android): réplica expo-sqlite + outbox
packages/core/       schema v2, HLC, protocolo de sync, datas em PT, recorrência, compilação de agentes
packages/ui/         design tokens (visual Woday) compartilhados
packages/daemon/     talosd + CLI (TypeScript executado direto pelo Node 24, sem build)
  src/v2/            API v2, sync, aparelhos, arquivos, transcrição, calendários
  src/engine/        executor de grafo · src/triggers/ · src/nodes/ · src/integrations/
  helpers/calendar/  helper EventKit (TalosCalendar.app)
packages/draw-web/   desenho (Excalidraw), embutido no desktop
workspace/           agentes, fluxos, prompts e skills versionados
```

Dados: `~/Library/Application Support/Talos` (`talos-v2.db`, token, anexos, modelos, backups) · Logs: `~/Library/Logs/Talos/daemon.log`.

## Desenvolvimento

```bash
npm run desktop:dev      # UI no navegador (http://127.0.0.1:1420/?url=…&token=…)
npm run desktop:app      # app Tauri em modo dev (hot reload)
npm run desktop:build    # Talos.app de release
npm run mobile:dev       # Expo (dev client)
npm test && npm run typecheck
```

Ícones: `npx tauri icon apps/desktop/assets/icon-source.png` (dentro de `apps/desktop`). Para testar com um banco isolado: `TALOS_DATA_DIR=/tmp/t TALOS_PORT=7795 npm run dev` e abra o app com as mesmas variáveis.

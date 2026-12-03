# Talos

Bots, automações e fluxos **locais** para macOS — a ideia do Grok Bot (agente sempre ligado, com *skills* e *routines*) + os gatilhos do Cursor Automations, rodando no seu Mac.

- **Daemon `talosd`** (Node 24, launchd): inicia com o Mac, se reinicia sozinho, executa tudo em segundo plano.
- **Talos.app** (SwiftUI): barra de menu, notificações com ações, modais de aprovação/formulário/resultado, histórico de execuções ao vivo, integrações, skills e **editor visual de fluxos** estilo n8n.
- **Execuções perdidas** (Mac desligado/dormindo) rodam ao ligar, conforme a política de cada agendamento.
- **Replicável**: `workspace/` versiona fluxos e skills; em outra máquina basta clonar e rodar `npm run setup`.

## Começar

```bash
npm run setup                    # deps, Playwright, LaunchAgent, compila o app
cp -R build/Talos.app /Applications/ && open /Applications/Talos.app
```

Requer Node 24+ e Xcode (para compilar o app). Os fluxos de `workspace/` são importados na primeira execução e as integrações (Claude Code, Cursor Agent, Grok) são detectadas automaticamente.

## Conceitos

| | |
|---|---|
| **Fluxo** | Grafo de nós: gatilhos → ações → lógica → humano → saída. |
| **Bot** | Fluxo simples criado por um assistente (gatilho → agente → resultado). Pode ser aberto no editor. |
| **Skill** | Instruções reutilizáveis anexadas aos nós de IA. |
| **Integração** | Claude Code, Cursor Agent, Grok, API HTTP, GitHub, Slack, Linear. Segredos no **Keychain**. |

### Chat
Conversas livres com as IAs conectadas (Claude Code, Cursor Agent, Grok), no estilo ChatGPT/claude.ai: histórico agrupado por data, busca, fixar/renomear, troca de IA no meio da conversa (o histórico vai junto), anexos (botão, arrastar ou colar imagem), ditado por voz (pt-BR, no próprio Mac), leitura das respostas em voz alta e respostas com gráficos/tabelas/KPIs. Cada conversa retoma a sessão do agente, então o contexto é mantido. Permissões por conversa: só ler, editar arquivos ou sem restrições.

### Executar agora (testar)
Todo bot/fluxo tem **Executar agora** (card, menu de contexto, editor ⌘↩, barra de menu). Funciona mesmo pausado e com qualquer gatilho: o Talos preenche um **exemplo realista** do que aquele gatilho enviaria (arquivo, webhook, PR do GitHub, mensagem do Slack…), você edita e acompanha cada passo ao vivo. Execuções de teste ficam marcadas como “teste” no histórico.

### Gatilhos
Manual (app, menubar, CLI, `talos://run/<id>`), Agendamento (cron + recuperação de execuções perdidas), Webhook, Arquivo/pasta, Sistema (ligou, acordou, tela desbloqueada, rede, app aberto/fechado), Outro fluxo terminou, GitHub, Slack, Linear e Polling HTTP (Sentry, PagerDuty, RSS…). GitHub/Slack/Linear usam polling local — não precisa expor porta.

### Nós
IA (Claude Code com MCP de navegador opcional, Cursor Agent, Grok) · Navegador (Playwright com o Chrome instalado) · HTTP · Shell, AppleScript, Atalhos, Arquivo, Abrir URL · If, Switch, Loop, Merge, Esperar, Variáveis, Código JS, Parar · Aprovação, Formulário, Notificação, Mostrar resultado · Slack, E-mail (Mail.app).

Templates: `{{trigger.campo}}`, `{{input.campo}}`, `{{steps.Nome do nó.text}}`, `{{vars.x}}`, `{{item}}`/`{{index}}` em loops, `{{a || "padrão"}}`.

## CLI

```bash
npm run talos -- service install|uninstall|restart|status|logs
npm run talos -- flows | runs | run "<nome>" '{"json":"opcional"}'
npm run talos -- export | import        # workspace/ (sem segredos)
npm run talos -- doctor
```

## Estrutura

```
packages/daemon/   talosd + CLI (TypeScript executado direto pelo Node 24, sem build)
  src/engine/      executor de grafo (ramos, merge, loop, retry, timeout, cancelamento, retomada após reboot)
  src/triggers/    cron + catch-up, arquivos, sistema, polling
  src/nodes/       catálogo de nós (o app gera os formulários a partir dos schemas)
  src/integrations/
apps/mac/          Talos.app (SwiftPM; scripts/build-mac.sh gera o .app)
workspace/         fluxos e skills versionados
```

Dados: `~/Library/Application Support/Talos` (SQLite, token, artefatos) · Logs: `~/Library/Logs/Talos/daemon.log` · API local: `http://127.0.0.1:7777` (token).

**Webhooks na rede local:** `http://<seu-mac>.local:7778/hooks/<fluxo>/<nó>?key=…` (porta separada, só `/hooks` e `/health`, chave por gatilho, limite por IP). A API de gerenciamento fica só em `127.0.0.1`. Desligue em Ajustes → Rede. Os campos do JSON enviado viram `{{trigger.campo}}`.

## Desenvolvimento do app

```bash
npm run mac:build                      # build/Talos.app
swift scripts/make-icon.swift apps/mac # regenera o ícone
TALOS_SNAPSHOT=/tmp/talos-snap TALOS_SNAPSHOT_QUIT=1 build/Talos.app/Contents/MacOS/Talos
# ↑ renderiza as telas (claro/escuro) em PNG; controles nativos aparecem como placeholders
```

## Testes

```bash
npm test          # engine + recuperação de execuções perdidas
npm run typecheck
```

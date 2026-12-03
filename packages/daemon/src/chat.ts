// Chats with the connected AI agents (Claude Code, Cursor Agent, Grok), with attachments and streaming.
import { copyFileSync, mkdirSync, statSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import type { Store } from './store.ts';
import { now } from './store.ts';
import { bus } from './events.ts';
import { log } from './log.ts';
import { DATA_DIR } from './paths.ts';
import { runAgentCli, expandHome, type AgentKind, type AgentState } from './agents.ts';
import { loadIntegration } from './integrations/index.ts';
import { RICH_OUTPUT_GUIDE } from './nodes/ai.ts';
import type { Attachment, Chat, ChatMessage } from './types.ts';

export const CHATS_DIR = join(DATA_DIR, 'chats');

const MODE_TOOLS: Record<Chat['mode'], { permissionMode: string; allowedTools?: string }> = {
  read: { permissionMode: 'default', allowedTools: 'Read,Glob,Grep,LS,WebSearch,WebFetch,TodoWrite' },
  edit: { permissionMode: 'acceptEdits', allowedTools: 'Read,Glob,Grep,LS,WebSearch,WebFetch,TodoWrite,Edit,Write,MultiEdit,Bash' },
  full: { permissionMode: 'bypassPermissions' },
};

const CHAT_SYSTEM = `Você está conversando com o usuário no app Talos (um assistente local no Mac).
Seja direto e útil. Quando o usuário anexar arquivos, eles estão nos caminhos informados: leia-os com suas ferramentas antes de responder.
O Talos também é o segundo cérebro do usuário: use as ferramentas mcp__talos_brain__* para buscar/ler/criar notas, gerenciar tarefas (checklists) e criar lembretes (notificam no Mac e no iPhone). Ex.: "me lembra amanhã às 9 de X" → create_reminder; "o que anotei sobre Y?" → search_notes.`;

function kindOf(name: string): Attachment['kind'] {
  const e = extname(name).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.bmp', '.tiff'].includes(e)) return 'image';
  if (e === '.pdf') return 'pdf';
  if (['.txt', '.md', '.csv', '.json', '.xml', '.html', '.js', '.ts', '.py', '.swift', '.go', '.sql', '.yaml', '.yml', '.log'].includes(e)) return 'text';
  return 'other';
}

export class ChatService {
  private store: Store;
  private running = new Map<string, AbortController>();

  constructor(store: Store) { this.store = store; mkdirSync(CHATS_DIR, { recursive: true }); }

  isRunning(chatId: string) { return this.running.has(chatId); }

  list(): Chat[] { return this.store.listChats().map((c) => ({ ...c, running: this.running.has(c.id) })); }

  create(body: Partial<Chat>): Chat {
    const agent = (body.agent ?? this.defaultAgent()) as AgentKind;
    const chat = this.store.saveChat({ ...body, agent, title: body.title ?? 'Nova conversa' });
    bus.publish({ type: 'chat.updated', chat });
    return chat;
  }

  update(id: string, body: Partial<Chat>): Chat {
    const cur = this.store.getChat(id);
    if (!cur) throw new Error('Conversa não encontrada');
    const switchingAgent = body.agent && body.agent !== cur.agent;
    const chat = this.store.saveChat({
      ...cur, ...body, agent: (body.agent ?? cur.agent) as AgentKind,
      // A different agent can't resume the other one's session: history goes as context instead.
      sessionId: switchingAgent || (body.cwd !== undefined && body.cwd !== cur.cwd) ? null : cur.sessionId,
      updatedAt: cur.updatedAt,
    });
    bus.publish({ type: 'chat.updated', chat });
    return chat;
  }

  remove(id: string) {
    this.stop(id);
    this.store.deleteChat(id);
    rmSync(join(CHATS_DIR, id), { recursive: true, force: true });
    bus.publish({ type: 'chat.deleted', chatId: id });
  }

  defaultAgent(): AgentKind {
    const its = this.store.listIntegrations();
    const ok = (t: string) => its.find((i) => i.type === t && i.status === 'ok') ?? null;
    return ((ok('claude_code') ?? ok('cursor_agent') ?? ok('grok') ?? its.find((i) => ['claude_code', 'cursor_agent', 'grok'].includes(i.type)))?.type ?? 'claude_code') as AgentKind;
  }

  /** Copies a local file (or base64 data) into the chat folder so the agent can read it. */
  attach(chatId: string, body: { path?: string; name?: string; base64?: string }): Attachment {
    if (!this.store.getChat(chatId)) throw new Error('Conversa não encontrada');
    const dir = join(CHATS_DIR, chatId);
    mkdirSync(dir, { recursive: true });
    let name = (body.name || (body.path ? basename(body.path) : `colado-${Date.now()}.png`)).replace(/[/\\]/g, '_');
    let dest = join(dir, name);
    let i = 1;
    while (existsSync(dest)) { const e = extname(name); dest = join(dir, `${basename(name, e)}-${i++}${e}`); }
    name = basename(dest);
    if (body.base64) writeFileSync(dest, Buffer.from(body.base64, 'base64'));
    else if (body.path) copyFileSync(expandHome(body.path)!, dest);
    else throw new Error('Informe path ou base64');
    return { name, path: dest, size: statSync(dest).size, kind: kindOf(name) };
  }

  stop(chatId: string) {
    const c = this.running.get(chatId);
    if (c) c.abort(new Error('Interrompido'));
  }

  send(chatId: string, text: string, attachments: Attachment[] = []): { user: ChatMessage; assistant: ChatMessage } {
    const chat = this.store.getChat(chatId);
    if (!chat) throw new Error('Conversa não encontrada');
    if (this.running.has(chatId)) throw new Error('Aguarde a resposta atual (ou interrompa)');
    if (!text.trim() && !attachments.length) throw new Error('Mensagem vazia');
    const history = this.store.listMessages(chatId);
    const user = this.store.addMessage({ chatId, role: 'user', content: text, attachments, status: 'done', error: null, meta: {} });
    if (chat.title === 'Nova conversa') {
      const t = (text.trim() || attachments[0]?.name || 'Conversa').replace(/\s+/g, ' ');
      chat.title = t.length > 48 ? t.slice(0, 46).trimEnd() + '…' : t;
    }
    this.store.saveChat({ ...chat, updatedAt: now() });
    const assistant = this.store.addMessage({ chatId, role: 'assistant', content: '', attachments: [], status: 'streaming', error: null, meta: { agent: chat.agent } });
    bus.publish({ type: 'chat.message', chatId, message: user });
    bus.publish({ type: 'chat.message', chatId, message: assistant });
    bus.publish({ type: 'chat.updated', chat: { ...this.store.getChat(chatId)!, running: true } });
    this.respond(this.store.getChat(chatId)!, user, assistant, history).catch((e) => log.error('chat', e));
    return { user, assistant };
  }

  /** Re-answers the last user message. */
  regenerate(chatId: string) {
    const msgs = this.store.listMessages(chatId);
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
    if (!lastUser) throw new Error('Nada para refazer');
    for (const m of msgs.filter((m) => m.createdAt >= lastUser.createdAt)) this.store.deleteMessage(m.id);
    // The agent's session already contains the old answer: start fresh with history as context.
    const chat = this.store.getChat(chatId)!;
    this.store.saveChat({ ...chat, sessionId: null });
    bus.publish({ type: 'chat.reset', chatId });
    return this.send(chatId, lastUser.content, lastUser.attachments);
  }

  private buildPrompt(text: string, attachments: Attachment[], history: ChatMessage[], withHistory: boolean): string {
    let prompt = '';
    if (withHistory && history.length) {
      const lines = history.filter((m) => m.status === 'done' && m.content).slice(-20)
        .map((m) => `${m.role === 'user' ? 'Usuário' : 'Assistente'}: ${m.content.slice(0, 4000)}`);
      if (lines.length) prompt += `<conversa_anterior>\n${lines.join('\n\n')}\n</conversa_anterior>\n\n`;
    }
    prompt += text.trim() || 'Analise os arquivos anexados.';
    if (attachments.length) {
      prompt += `\n\nArquivos anexados (leia antes de responder):\n${attachments.map((a) => `- ${a.path} (${a.kind}, ${Math.round(a.size / 1024)} KB)`).join('\n')}`;
    }
    return prompt;
  }

  private async respond(chat: Chat, user: ChatMessage, assistant: ChatMessage, history: ChatMessage[]) {
    const controller = new AbortController();
    this.running.set(chat.id, controller);
    let lastPush = 0;
    let latest = '';
    let pending: NodeJS.Timeout | null = null;
    const push = (s: AgentState, force = false) => {
      latest = s.final;
      const emit = () => {
        lastPush = Date.now();
        bus.publish({ type: 'chat.delta', chatId: chat.id, messageId: assistant.id, text: s.final, tools: s.tools.slice(-12) });
      };
      if (pending) { clearTimeout(pending); pending = null; }
      if (force || Date.now() - lastPush > 80) emit(); else pending = setTimeout(emit, 80);
    };
    const started = Date.now();
    try {
      const { integration, secrets } = await loadIntegration(this.store, chat.integrationId ?? undefined, [chat.agent]);
      const skill = chat.skillId ? this.store.getSkill(chat.skillId) : null;
      const systemExtra = [CHAT_SYSTEM, skill ? `# Skill: ${skill.name}\n${skill.instructions}` : '', RICH_OUTPUT_GUIDE].filter(Boolean).join('\n\n');
      const mode = MODE_TOOLS[chat.mode] ?? MODE_TOOLS.read;
      const run = (resume?: string) => runAgentCli({
        agent: chat.agent, integration, secrets,
        prompt: this.buildPrompt(user.content, user.attachments, history, !resume),
        systemExtra, cwd: chat.cwd ?? undefined, model: chat.model ?? undefined,
        permissionMode: chat.agent === 'cursor_agent' ? undefined : mode.permissionMode,
        allowedTools: chat.agent === 'claude_code' ? mode.allowedTools : undefined,
        force: chat.mode === 'full', resume, addDirs: [join(CHATS_DIR, chat.id)], brain: chat.agent === 'claude_code',
        partial: chat.agent !== 'grok', signal: controller.signal, onUpdate: (s) => push(s),
      });
      let r;
      try { r = await run(chat.sessionId ?? undefined); }
      catch (e) {
        if (!chat.sessionId || controller.signal.aborted) throw e;
        log.warn(`chat ${chat.id}: retomar sessão falhou, reenviando com histórico`);
        r = await run(undefined);
      }
      if (pending) clearTimeout(pending);
      const meta = { agent: chat.agent, agentName: integration.name, tools: r.tools, durationMs: Date.now() - started, costUsd: r.costUsd, transcript: r.transcript };
      this.store.updateMessage(assistant.id, { content: r.text, status: 'done', meta });
      this.store.saveChat({ ...this.store.getChat(chat.id)!, sessionId: r.sessionId ?? null, updatedAt: now() });
    } catch (e: any) {
      if (pending) clearTimeout(pending);
      const cancelled = controller.signal.aborted;
      const partial = latest;
      this.store.updateMessage(assistant.id, {
        status: cancelled ? 'cancelled' : 'error', error: cancelled ? null : (e?.message ?? String(e)),
        content: partial, meta: { agent: chat.agent, durationMs: Date.now() - started },
      });
    } finally {
      this.running.delete(chat.id);
      bus.publish({ type: 'chat.message', chatId: chat.id, message: this.store.getMessage(assistant.id) });
      bus.publish({ type: 'chat.updated', chat: { ...this.store.getChat(chat.id)!, running: false } });
    }
  }
}

// Shared runner for agent CLIs (Claude Code, Cursor Agent, Grok): used by flow nodes and by chats.
import { homedir } from 'node:os';
import { runProc, which } from './proc.ts';
import { fileURLToPath } from 'node:url';
import { PORT } from './paths.ts';
import type { Integration } from './types.ts';

export type AgentKind = 'claude_code' | 'cursor_agent' | 'grok';

export const AGENT_BINARIES: Record<AgentKind, string> = { claude_code: 'claude', cursor_agent: 'cursor-agent', grok: 'grok' };

const PLAYWRIGHT_MCP = { playwright: { command: 'npx', args: ['-y', '@playwright/mcp@latest'] } };
/** Talos second brain (notes, tasks, reminders) — see src/brain/mcp.ts. */
const BRAIN_MCP = { talos_brain: { command: process.execPath, args: ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('./brain/mcp.ts', import.meta.url))], env: { TALOS_PORT: String(PORT), TALOS_DATA_DIR: process.env.TALOS_DATA_DIR ?? '' } } };

export const LOGIN_CMD: Record<AgentKind, string> = { claude_code: 'claude auth login', cursor_agent: 'cursor-agent login', grok: 'grok login' };

export const expandHome = (p?: string) => (p ? p.replace(/^~(?=$|\/)/, homedir()) : p);

export interface AgentRunOptions {
  agent: AgentKind;
  integration: Integration;
  secrets: Record<string, string>;
  prompt: string;
  systemExtra?: string;
  cwd?: string;
  model?: string;
  permissionMode?: string;
  allowedTools?: string;
  browser?: boolean;
  brain?: boolean;              // expose the second brain MCP (talos_brain)
  maxTurns?: number;
  resume?: string;
  force?: boolean;
  trust?: boolean;
  addDirs?: string[];
  partial?: boolean;            // stream text deltas when the CLI supports it
  signal?: AbortSignal;
  log?: (line: string) => void;
  onUpdate?: (s: AgentState) => void;
}

export interface AgentState {
  text: string;        // everything the agent wrote (narration + answer)
  final: string;       // text after the last tool call = the answer
  result?: string;
  sessionId?: string;
  cost?: number;
  isError: boolean;
  tools: { name: string; detail?: string }[];
}

export interface AgentResult {
  text: string;
  transcript?: string;
  sessionId?: string;
  costUsd?: number;
  durationMs: number;
  tools: { name: string; detail?: string }[];
}

function buildArgs(o: AgentRunOptions, cfg: Record<string, any>): string[] {
  const model = o.model || cfg.model;
  const perm = o.permissionMode || cfg.permissionMode;
  const sys = o.systemExtra ?? '';
  if (o.agent === 'claude_code') {
    const a = ['-p', o.prompt, '--output-format', 'stream-json', '--verbose'];
    if (o.partial) a.push('--include-partial-messages');
    if (model) a.push('--model', model);
    if (perm) a.push('--permission-mode', perm);
    const tools = String(o.allowedTools ?? '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
    const servers: Record<string, unknown> = {};
    if (o.browser) { Object.assign(servers, PLAYWRIGHT_MCP); tools.push('mcp__playwright'); }
    if (o.brain) { Object.assign(servers, BRAIN_MCP); tools.push('mcp__talos_brain'); }
    if (Object.keys(servers).length) a.push('--mcp-config', JSON.stringify({ mcpServers: servers }));
    if (tools.length) a.push('--allowedTools', tools.join(','));
    if (o.maxTurns) a.push('--max-turns', String(o.maxTurns));
    if (o.resume) a.push('--resume', o.resume);
    for (const d of o.addDirs ?? []) a.push('--add-dir', d);
    if (sys) a.push('--append-system-prompt', sys);
    return a;
  }
  if (o.agent === 'cursor_agent') {
    // Cursor has no system-prompt flag: instructions go before the prompt (only on the first turn).
    const full = sys && !o.resume ? `${sys}\n\n---\n\n${o.prompt}` : o.prompt;
    const a = ['-p', full, '--output-format', 'stream-json'];
    if (o.partial) a.push('--stream-partial-output');
    if (model) a.push('--model', model);
    if (o.trust !== false) a.push('--trust'); // headless runs can't answer "Workspace Trust"
    if (o.force || perm === 'bypassPermissions') a.push('--force');
    if (o.resume) a.push('--resume', o.resume);
    return a;
  }
  const a = ['-p', o.prompt, '--output-format', 'stream-json'];
  if (model) a.push('-m', model);
  if (perm) a.push('--permission-mode', perm);
  if (perm === 'bypassPermissions') a.push('--always-approve');
  if (o.maxTurns) a.push('--max-turns', String(o.maxTurns));
  if (sys) a.push('--rules', sys);
  if (o.resume) a.push('--resume', o.resume);
  for (const d of o.addDirs ?? []) a.push('--add-dir', d);
  return a;
}

/** Parses stream-json from claude / cursor-agent / grok (whole messages and partial deltas). */
function makeParser(log: (t: string) => void, onUpdate?: (s: AgentState) => void) {
  let buf = '';
  const state: AgentState = { text: '', final: '', isError: false, tools: [] };
  let streamedThisMessage = false;
  let segment = ''; // text received as deltas since the last boundary (to drop the consolidated repeat)
  const addText = (t: string) => { state.text += t; state.final += t; segment += t; };
  const tool = (name: string, detail?: string) => {
    state.final = ''; segment = '';
    if (state.text && !state.text.endsWith('\n\n')) state.text += '\n\n';
    state.tools.push({ name, detail });
    log(`🔧 ${name}${detail ? ' ' + detail : ''}`);
  };
  const handle = (ev: any) => {
    if (!ev || typeof ev !== 'object') return;
    if (ev.session_id) state.sessionId = ev.session_id;
    const t = ev.type;
    if (t === 'stream_event' && ev.event) {
      const e = ev.event;
      if (e.type === 'message_start') streamedThisMessage = false;
      if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text) {
        streamedThisMessage = true; addText(e.delta.text);
      }
    } else if (t === 'assistant' && ev.message?.content) {
      const content = Array.isArray(ev.message.content) ? ev.message.content : [];
      for (const block of content) {
        if (block.type === 'text' && block.text) {
          // Cursor (--stream-partial-output) sends deltas with timestamp_ms, then the whole message again without it.
          const consolidated = ev.timestamp_ms === undefined && segment && (block.text === segment || segment.endsWith(block.text) || block.text.trim() === segment.trim());
          if (consolidated) { segment = ''; continue; }
          if (!streamedThisMessage) addText(block.text);
          if (ev.timestamp_ms === undefined) log(block.text);
        } else if (block.type === 'tool_use') {
          tool(block.name, toolDetail(block.input));
        }
      }
      streamedThisMessage = false;
    } else if (t === 'tool_call' && ev.subtype === 'started') {
      const key = Object.keys(ev.tool_call ?? {})[0] ?? 'tool';
      tool(key.replace(/ToolCall$/, ''), toolDetail(ev.tool_call?.[key]?.args));
    } else if (t === 'result') {
      if (typeof ev.result === 'string') state.result = ev.result;
      if (typeof ev.total_cost_usd === 'number') state.cost = ev.total_cost_usd;
      state.isError = !!ev.is_error || ev.subtype === 'error';
    } else if ((t === 'text' || t === 'message' || t === 'content' || t === 'delta') && typeof (ev.text ?? ev.content ?? ev.delta) === 'string') {
      const s = ev.text ?? ev.content ?? ev.delta; addText(s); log(s);
    }
    onUpdate?.(state);
  };
  return {
    state,
    push(chunk: string) {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        try { handle(JSON.parse(line)); } catch { log(line); }
      }
    },
    end() { if (buf.trim()) { try { handle(JSON.parse(buf)); } catch { log(buf); } } buf = ''; },
  };
}

function toolDetail(input: any): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const v = input.file_path ?? input.path ?? input.command ?? input.pattern ?? input.url ?? input.query ?? input.description;
  return typeof v === 'string' ? v.slice(0, 120) : undefined;
}

export async function runAgentCli(o: AgentRunOptions): Promise<AgentResult> {
  const cfg = o.integration.config ?? {};
  const bin = (await which(cfg.binary || AGENT_BINARIES[o.agent])) ?? cfg.binary ?? AGENT_BINARIES[o.agent];
  const args = buildArgs(o, cfg);
  const cwd = expandHome(o.cwd || cfg.cwd) || homedir();
  if (o.agent === 'grok') args.push('--cwd', cwd);
  const env: Record<string, string> = {};
  if (o.agent === 'cursor_agent' && o.secrets.apiKey) env.CURSOR_API_KEY = o.secrets.apiKey;
  const log = o.log ?? (() => {});
  log(`$ ${bin} ${args.map((a) => (a.length > 80 ? a.slice(0, 77) + '…' : a)).join(' ')}\n(cwd: ${cwd})`);

  const parser = makeParser(log, o.onUpdate);
  const started = Date.now();
  const r = await runProc(bin, args, {
    cwd, env, signal: o.signal,
    onStdout: (d) => parser.push(d),
    onStderr: (d) => { if (d.trim()) log(`[stderr] ${d.trim()}`); },
  });
  parser.end();
  const s = parser.state;
  const text = s.final.trim() || (s.result ?? s.text ?? '').trim() || r.stdout.trim();
  if (o.signal?.aborted) throw o.signal.reason ?? new Error('Cancelado');
  if (r.code !== 0 || s.isError) {
    const detail = (r.stderr || text).trim();
    if (/oauth|authenticat|not logged in|log ?in required|unauthorized|invalid api key|please run .*login/i.test(detail)) {
      throw new Error(`${o.integration.name} não está logado neste Mac. Abra o Terminal e rode: ${LOGIN_CMD[o.agent]}`);
    }
    throw new Error(`${o.integration.name} saiu com código ${r.code}: ${detail.slice(0, 500)}`);
  }
  const transcript = s.text.trim();
  return {
    text, sessionId: s.sessionId, costUsd: s.cost, durationMs: Date.now() - started, tools: s.tools,
    transcript: transcript && transcript !== text ? transcript : undefined,
  };
}

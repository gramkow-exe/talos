import { useEffect, useRef, useState } from 'react';
import { Plus, Send, Square, Trash2, MessageSquare, Pin, Wrench, Mic } from 'lucide-react';
import { del, get, onEvent, patch, post } from '../lib/api.ts';
import { native } from '../lib/native.ts';
import { ago, useFetch } from '../lib/automation.ts';
import { Markdown } from '../components/Markdown.tsx';
import { Empty } from '../components/ui.tsx';
import { ui } from '../lib/ui-state.ts';
import { dictation } from '../components/Recorder.tsx';

interface Msg { id: string; role: 'user' | 'assistant' | 'system'; content: string; status: string; error: string | null; meta?: any }
interface ChatT { id: string; title: string; agent: string; pinned: boolean; running?: boolean; updatedAt?: string; createdAt: string; skillId?: string | null; mode?: string }

export function ChatView({ id }: { id?: string | null }) {
  const { data: chats, reload } = useFetch<ChatT[]>('/chats', ['chat.updated', 'chat.deleted']);
  const current = id ?? chats?.[0]?.id ?? null;
  const create = async () => { const c = await post<ChatT>('/chats', {}); reload(); ui.go({ view: 'chat', id: c.id }); };
  return (
    <div className="notes-layout" style={{ gridTemplateColumns: '250px 1fr' }}>
      <div className="notes-list">
        <div className="row" style={{ padding: '14px 6px 10px' }}><b className="grow" style={{ fontSize: 17 }}>Chat</b><button className="icon-btn" onClick={create}><Plus /></button></div>
        {(chats ?? []).sort((a, b) => Number(b.pinned) - Number(a.pinned)).map((c) => (
          <div key={c.id} className={`note-item ${c.id === current ? 'active' : ''}`} onClick={() => ui.go({ view: 'chat', id: c.id })}>
            <div className="t ellipsis">{c.pinned && '📌 '}{c.title}</div>
            <div className="d">{c.running ? '● respondendo…' : ago(c.updatedAt ?? c.createdAt)} · {c.agent.replace('_', ' ')}</div>
          </div>
        ))}
        {chats && !chats.length && <Empty title="Nenhuma conversa" />}
      </div>
      {current ? <Conversation key={current} id={current} onChanged={reload} /> : <Empty icon={<MessageSquare />} title="Comece uma conversa" />}
    </div>
  );
}

export function Conversation({ id, onChanged, compact }: { id: string; onChanged?: () => void; compact?: boolean }) {
  const [chat, setChat] = useState<(ChatT & { messages: Msg[] }) | null>(null);
  const [live, setLive] = useState<{ messageId: string; text: string; tools: any[] } | null>(null);
  const [text, setText] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const load = () => get(`/chats/${id}`).then(setChat).catch(() => {});
  useEffect(() => { load(); }, [id]);
  useEffect(() => onEvent((e) => {
    if (e.chatId !== id && e.chat?.id !== id) return;
    if (e.type === 'chat.delta') setLive({ messageId: e.messageId, text: e.text, tools: e.tools ?? [] });
    if (e.type === 'chat.message' || e.type === 'chat.updated' || e.type === 'chat.reset') { load(); if (e.type === 'chat.message' && e.message?.role === 'assistant' && e.message?.status !== 'streaming') setLive(null); }
  }), [id]);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight, behavior: 'smooth' }); }, [chat?.messages.length, live?.text]);
  useEffect(() => {
    const h = (e: Event) => setText((e as CustomEvent).detail);
    window.addEventListener('chat:fill', h);
    return () => window.removeEventListener('chat:fill', h);
  }, []);
  const send = async (t = text) => {
    if (!t.trim()) return;
    setText('');
    await post(`/chats/${id}/messages`, { text: t });
    load(); onChanged?.();
  };
  if (!chat) return <div className="empty">Carregando…</div>;
  return (
    <div className="chat">
      {!compact && <div className="row" style={{ padding: '14px 24px', borderBottom: '1px solid var(--divider)' }}>
        <input className="note-title" style={{ fontSize: 17, margin: 0, flex: 1 }} defaultValue={chat.title} onBlur={(e) => e.target.value !== chat.title && patch(`/chats/${id}`, { title: e.target.value }).then(onChanged)} />
        <button className="icon-btn" title="Fixar" onClick={() => patch(`/chats/${id}`, { pinned: !chat.pinned }).then(() => { load(); onChanged?.(); })}><Pin fill={chat.pinned ? 'currentColor' : 'none'} /></button>
        <button className="icon-btn" title="Excluir" onClick={async () => { if (await native.confirm('Excluir conversa?')) { await del(`/chats/${id}`); onChanged?.(); ui.go({ view: 'chat' }); } }}><Trash2 /></button>
      </div>}
      <div className="chat-log" ref={log}><div className="inner" style={compact ? { padding: '0 16px' } : undefined}>
        {chat.messages.map((m) => m.role === 'user'
          ? <div key={m.id} className="msg-user">{m.content}</div>
          : <div key={m.id} className="msg-ai">
              {live?.messageId === m.id ? <>{live.tools.map((t, i) => <span key={i} className="tool-pill"><Wrench size={11} />{t.name ?? t.tool ?? 'ferramenta'}</span>)}<Markdown text={live.text || '…'} /></>
                : m.error ? <div style={{ color: 'var(--danger)' }}>{m.error}</div> : <Markdown text={m.content} />}
            </div>)}
        {!chat.messages.length && <Empty title="Pergunte qualquer coisa" hint="O agente tem acesso às suas notas, tarefas e agenda quando habilitado." />}
      </div></div>
      <div className="composer" style={compact ? { padding: '0 12px', marginBottom: 12 } : undefined}>
        <div className="box">
          <textarea rows={Math.min(8, Math.max(1, text.split('\n').length))} value={text} placeholder="Mensagem…" onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
          <div className="row">
            <button className="icon-btn" title="Ditado" onClick={() => dictation((t) => setText((x) => (x ? x + ' ' : '') + t))}><Mic /></button>
            <span className="faint" style={{ fontSize: 11.5 }}>{chat.agent.replace('_', ' ')}{chat.mode ? ` · ${chat.mode}` : ''}</span>
            <div className="grow" />
            {chat.running ? <button className="btn sm" onClick={() => post(`/chats/${id}/stop`)}><Square />Parar</button>
              : <button className="btn sm primary" disabled={!text.trim()} onClick={() => send()}><Send />Enviar</button>}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Right-hand AI panel (⌘J): a pinned "Assistente" conversation with quick actions. */
export function AIPanel() {
  const [chatId, setChatId] = useState<string | null>(localStorage.getItem('talos.aiChat'));
  useEffect(() => {
    (async () => {
      if (chatId) { try { await get(`/chats/${chatId}`); return; } catch { /* recreate */ } }
      const c = await post<ChatT>('/chats', { title: 'Assistente', mode: 'read' });
      localStorage.setItem('talos.aiChat', c.id); setChatId(c.id);
    })().catch(() => {});
  }, []);
  useEffect(() => {
    const h = (e: Event) => { ui.toggleAI(true); const t = (e as CustomEvent).detail as string; if (chatId) post(`/chats/${chatId}/messages`, { text: t }).catch((x) => ui.toast(x.message)); };
    window.addEventListener('ai:prompt', h);
    return () => window.removeEventListener('ai:prompt', h);
  }, [chatId]);
  return (
    <div className="card-main">
      <div className="row" style={{ padding: '14px 16px 8px' }}><b className="grow" style={{ fontSize: 15 }}>✨ Assistente</b>
        <button className="btn sm ghost" onClick={async () => { const c = await post<ChatT>('/chats', { title: 'Assistente', mode: 'read' }); localStorage.setItem('talos.aiChat', c.id); setChatId(c.id); }}>Nova</button>
        <button className="icon-btn" onClick={() => ui.toggleAI(false)}>✕</button></div>
      <div className="row" style={{ padding: '0 14px 8px', flexWrap: 'wrap', gap: 4 }}>
        {[['Planejar o dia', 'Planeje meu dia com base nas minhas tarefas, hábitos e eventos de hoje. Sugira uma ordem e horários.'], ['Resumo da semana', 'Resuma o que concluí nesta semana e o que ficou pendente.'], ['Próxima reunião', 'Prepare um briefing para a minha próxima reunião de hoje.']].map(([l, p]) =>
          <button key={l} className="chip" onClick={() => window.dispatchEvent(new CustomEvent('ai:prompt', { detail: p }))}>{l}</button>)}
      </div>
      {chatId ? <Conversation id={chatId} compact /> : <div className="empty">Conectando…</div>}
    </div>
  );
}

// Quick Launcher (⌥Space): a floating NSPanel over any app. Type to search everything or to
// create in natural language ("reunião amanhã 10h com fornecedor", "Ligar contador sexta #fiscal").
import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, CheckCircle2, FileText, Calendar, Mic, Bot, Plus, Sun, Inbox, Hash, ArrowRight, Video } from 'lucide-react';
import { dayLabel } from '@talos/ui';
import { rruleLabel } from '@talos/core';
import { useData } from '../lib/store.ts';
import { lists, notes, openTasks, parseQuickAdd, quickAdd, createNote, eventsBetween, tags, listIcon, type Task } from '../lib/data.ts';
import { get, post } from '../lib/api.ts';
import { native } from '../lib/native.ts';

interface Item { key: string; group: string; icon: any; label: React.ReactNode; hint?: string; run: () => void | Promise<void> }

export function Launcher() {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const [fts, setFts] = useState<any[]>([]);
  const [agents, setAgents] = useState<any[]>([]);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const focus = () => { setQ(''); setSel(0); setTimeout(() => input.current?.focus(), 30); get('/flows').then(setAgents).catch(() => {}); };
    focus();
    const off = native.listen('launcher:open', focus);
    return () => { off.then((f) => f()); };
  }, []);
  useEffect(() => {
    if (q.trim().length < 2) { setFts([]); return; }
    const t = setTimeout(() => get<any[]>(`/v2/search?q=${encodeURIComponent(q)}&limit=8`).then(setFts).catch(() => {}), 120);
    return () => clearTimeout(t);
  }, [q]);
  const close = () => { setQ(''); native.hideWindow(); };
  const open = (route: string) => { native.openMain(route); close(); };
  const p = useMemo(() => (q.trim() ? parseQuickAdd(q) : null), [q]);

  const items: Item[] = useData(() => {
    const out: Item[] = [];
    const ql = q.trim().toLowerCase();
    if (p) {
      const meta = [p.due && `${dayLabel(p.due)}${p.time ? ` ${p.time}` : ''}`, p.rrule && rruleLabel(p.rrule), p.tags.map((t) => `#${t}`).join(' '), p.priority ? '!'.repeat(p.priority) : ''].filter(Boolean).join(' · ');
      out.push({ key: 'new-task', group: 'Criar', icon: CheckCircle2, label: <>Nova tarefa: <b>{p.title}</b></>, hint: meta || 'Inbox', run: async () => { await quickAdd(q); close(); } });
      if (p.due && p.time) out.push({ key: 'new-event', group: 'Criar', icon: Video, label: <>Novo evento: <b>{p.title}</b></>, hint: `${dayLabel(p.due)} ${p.time}`, run: async () => { await quickAdd(/^(reuni|call|meet|evento)/i.test(q) ? q : `evento ${q}`); close(); } });
      out.push({ key: 'new-note', group: 'Criar', icon: FileText, label: <>Nova nota: <b>{q.trim()}</b></>, run: async () => { const id = await createNote({ title: q.trim() }); open(`note:${id}`); } });
      out.push({ key: 'ask', group: 'Criar', icon: Bot, label: <>Perguntar ao assistente</>, hint: 'Painel de IA', run: () => open(`ai:${q}`) });
    }
    if (!ql) {
      out.push({ key: 'go-today', group: 'Ir para', icon: Sun, label: 'Hoje', run: () => open('today') });
      out.push({ key: 'go-inbox', group: 'Ir para', icon: Inbox, label: 'Inbox', run: () => open('inbox') });
      out.push({ key: 'go-cal', group: 'Ir para', icon: Calendar, label: 'Calendário', run: () => open('calendar') });
      out.push({ key: 'rec', group: 'Ações', icon: Mic, label: 'Gravar áudio', run: () => open('record') });
      const now = new Date(); const evs = eventsBetween(now, new Date(now.getTime() + 8 * 3600000)).slice(0, 3);
      for (const e of evs) out.push({ key: `ev-${e.id}${e.occ}`, group: 'Agenda', icon: e.meeting_url ? Video : Calendar, label: e.title, hint: new Date(e.start_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + (e.meeting_url ? ' · Entrar' : ''), run: () => { if (e.meeting_url) { native.openUrl(e.meeting_url); close(); } else open('calendar'); } });
      return out;
    }
    const tasks = openTasks().filter((t: Task) => t.title.toLowerCase().includes(ql)).slice(0, 6);
    for (const t of tasks) out.push({ key: `t-${t.id}`, group: 'Tarefas', icon: CheckCircle2, label: t.title, hint: t.due_date ? dayLabel(t.due_date) : undefined, run: () => open(`task:${t.id}`) });
    const ns = notes().filter((n) => n.title.toLowerCase().includes(ql)).slice(0, 5);
    const seen = new Set(ns.map((n) => n.id));
    for (const n of ns) out.push({ key: `n-${n.id}`, group: 'Notas', icon: FileText, label: `${n.icon ?? ''} ${n.title || 'Sem título'}`, run: () => open(`note:${n.id}`) });
    for (const h of fts) if (h.entity_type === 'note' && !seen.has(h.entity_id)) out.push({ key: `f-${h.entity_id}`, group: 'Notas', icon: FileText, label: h.title || 'Nota', hint: String(h.snippet ?? '').replace(/[«»]/g, '').slice(0, 60), run: () => open(`note:${h.entity_id}`) });
    for (const l of lists().filter((l) => l.name.toLowerCase().includes(ql)).slice(0, 3)) out.push({ key: `l-${l.id}`, group: 'Listas', icon: ArrowRight, label: `${listIcon(l)} ${l.name}`, run: () => open(`list:${l.id}`) });
    for (const t of tags().filter((t) => t.name.toLowerCase().includes(ql.replace('#', ''))).slice(0, 3)) out.push({ key: `tg-${t.id}`, group: 'Tags', icon: Hash, label: t.name, run: () => open(`tag:${t.id}`) });
    for (const a of agents.filter((a) => a.name.toLowerCase().includes(ql)).slice(0, 4)) out.push({ key: `a-${a.id}`, group: 'Executar', icon: Bot, label: `Executar ${a.name}`, run: async () => { await post(`/flows/${a.id}/run`, {}); close(); } });
    return out;
  }, [q, fts, agents, p]);

  useEffect(() => { if (sel >= items.length) setSel(0); }, [items.length]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); native.haptic(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); native.haptic(1); }
    else if (e.key === 'Enter') { e.preventDefault(); items[sel]?.run(); }
  };
  let lastGroup = '';
  return (
    <div className="launcher" onMouseDown={(e) => { if ((e.target as HTMLElement).classList.contains('launcher')) native.startDragging(); }}>
      <div className="q"><Search size={20} /><input ref={input} value={q} placeholder="Buscar ou criar… (ex.: Reunião amanhã 10h)" onChange={(e) => { setQ(e.target.value); setSel(0); }} onKeyDown={onKey} autoFocus />
        {p?.due && <span className="pill">{dayLabel(p.due)}{p.time ? ` ${p.time}` : ''}</span>}</div>
      <div className="results">
        {items.map((it, i) => {
          const header = it.group !== lastGroup ? <div className="grp">{it.group}</div> : null; lastGroup = it.group;
          return <div key={it.key}>{header}<div className={`res ${i === sel ? 'sel' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => it.run()}><it.icon /><span className="ellipsis">{it.label}</span>{it.hint && <span className="k">{it.hint}</span>}</div></div>;
        })}
      </div>
      <div className="foot"><span><kbd>↵</kbd> abrir</span><span><kbd>↑↓</kbd> navegar</span><span><kbd>esc</kbd> fechar</span><span style={{ marginLeft: 'auto' }}>#tag · !prioridade · @lista · todo dia</span></div>
    </div>
  );
}
void Plus;

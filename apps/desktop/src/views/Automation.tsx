import { useEffect, useState } from 'react';
import { ChevronRight, Bot, Play, Plus, Workflow, Trash2, Pencil, CheckCircle2, XCircle, RotateCw, Square, Plug, Wand2, BookText, Copy, Clock, Zap, Sparkles } from 'lucide-react';
import { upsert, remove, uuidv7, agentShape, compileAgent } from '@talos/core';
import { del, patch, post, put, get } from '../lib/api.ts';
import { native } from '../lib/native.ts';
import { mutate, rows, useData } from '../lib/store.ts';
import { ago, nodeDef, resultText, statusLabel, useFetch, useMeta, type Flow, type FlowNode, type Run } from '../lib/automation.ts';
import { Empty, Modal, PageHead, Switch, Seg } from '../components/ui.tsx';
import { Fields } from '../components/Fields.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { ui } from '../lib/ui-state.ts';

const triggerLabel = (n: FlowNode) => n.type === 'trigger.schedule' ? `⏰ ${n.config.cron ?? ''}` : n.type === 'trigger.manual' ? '▶︎ Manual' : n.type === 'trigger.webhook' ? '🔗 Webhook' : n.name;

export async function runNow(f: { id: string; name: string }) {
  try { await post(`/flows/${f.id}/run`, {}); ui.toast(`Executando “${f.name}”…`); } catch (e: any) { ui.toast(e.message); }
}

// ── Dashboard ───────────────────────────────────────────────────────────
export function DashboardView() {
  const { data: stats } = useFetch<any>('/stats', ['run.']);
  const { data: rawDaily } = useFetch<{ day: string; status: string; count: number }[]>('/stats/daily?days=14', ['run.finished']);
  const daily = Object.values((rawDaily ?? []).reduce((acc: Record<string, any>, r) => {
    const d = (acc[r.day] ??= { date: r.day, success: 0, error: 0 });
    if (r.status === 'success') d.success += r.count; else if (r.status === 'error') d.error += r.count;
    return acc;
  }, {})) as { date: string; success: number; error: number }[];
  const last = stats?.last24h ?? {};
  const total24 = Object.values(last).reduce((a: number, b: any) => a + Number(b), 0);
  const { data: runs } = useFetch<Run[]>('/runs?limit=12', ['run.']);
  const { data: upcoming } = useFetch<any[]>('/schedule/upcoming', ['flows.changed']);
  const max = Math.max(1, ...daily.map((d) => (d.success ?? 0) + (d.error ?? 0)));
  return (
    <>
      <PageHead title="Painel" sub="Automação em resumo" />
      <div className="page">
        <div className="kpis">
          <div className="kpi"><div className="v">{stats?.flows ?? '–'}</div><div className="l">agentes e fluxos</div></div>
          <div className="kpi"><div className="v">{total24}</div><div className="l">execuções em 24 h</div></div>
          <div className="kpi"><div className="v">{stats?.activeRuns ?? 0}</div><div className="l">em execução</div></div>
          <div className="kpi"><div className="v" style={{ color: last.error ? 'var(--danger)' : undefined }}>{last.error ?? 0}</div><div className="l">erros em 24 h</div></div>
          <div className="kpi"><div className="v">{stats?.pendingApprovals ?? 0}</div><div className="l">aprovações pendentes</div></div>
          <div className="kpi"><div className="v">{stats?.unseenResults ?? 0}</div><div className="l">resultados não vistos</div></div>
        </div>
        <div className="grid2" style={{ marginTop: 20 }}>
          <div>
            <div className="section-head"><h3>Últimos 14 dias</h3></div>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, height: 140, padding: '10px 0' }}>
              {daily.map((d) => (
                <div key={d.date} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }} title={`${d.date}: ${d.success ?? 0} ok, ${d.error ?? 0} erros`}>
                  <div style={{ width: '100%', display: 'flex', flexDirection: 'column-reverse', height: 110, justifyContent: 'flex-start' }}>
                    <div style={{ height: `${((d.success ?? 0) / max) * 100}%`, background: 'var(--success)', borderRadius: 4, minHeight: d.success ? 3 : 0 }} />
                    <div style={{ height: `${((d.error ?? 0) / max) * 100}%`, background: 'var(--danger)', borderRadius: 4, marginBottom: 2, minHeight: d.error ? 3 : 0 }} />
                  </div>
                  <span className="faint" style={{ fontSize: 10 }}>{String(d.date).slice(8)}</span>
                </div>
              ))}
            </div>
            <div className="section-head" style={{ marginTop: 16 }}><h3>Execuções recentes</h3><button className="btn sm ghost right" onClick={() => ui.go({ view: 'runs' })}>Ver todas</button></div>
            {(runs ?? []).map((r) => <RunLine key={r.id} r={r} />)}
          </div>
          <div>
            <div className="section-head"><h3>Próximos agendamentos</h3></div>
            {(upcoming ?? []).slice(0, 10).map((u, i) => (
              <div key={i} className="event-row"><span className="time">{new Date(u.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span><span className="bar" style={{ background: 'var(--accent)' }} />
                <div className="grow"><div className="title ellipsis">{u.flowName}</div><div className="faint" style={{ fontSize: 12 }}>{new Date(u.at).toLocaleDateString('pt-BR', { weekday: 'short', day: 'numeric', month: 'short' })} · {u.cron}</div></div></div>
            ))}
            {!upcoming?.length && <div className="faint" style={{ padding: 8 }}>Nada agendado.</div>}
          </div>
        </div>
      </div>
    </>
  );
}

function RunLine({ r, onOpen }: { r: Run; onOpen?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="event-row" onClick={() => (onOpen ? onOpen() : setOpen(true))}>
        <span className={`status-dot status-${r.status}`} style={{ marginTop: 6 }} />
        <div className="grow"><div className="title ellipsis">{r.flowName}</div><div className="faint" style={{ fontSize: 12 }}>{statusLabel[r.status] ?? r.status} · {ago(r.createdAt)}{r.trigger?.type ? ` · ${String(r.trigger.type).replace('trigger.', '')}` : ''}</div></div>
        {!r.seenAt && r.status === 'success' && <span className="pill" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>novo</span>}
      </div>
      {open && <RunDetail id={r.id} onClose={() => setOpen(false)} />}
    </>
  );
}

export function RunDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const { data: run, reload } = useFetch<Run>(`/runs/${id}`, ['run.']);
  const [tab, setTab] = useState<'result' | 'steps'>('result');
  const [editing, setEditing] = useState<string | null>(null);
  useEffect(() => { post(`/runs/${id}/seen`).catch(() => {}); }, [id]);
  return (
    <Modal onClose={onClose} width={780}>
      {!run ? <div className="empty">Carregando…</div> : <>
        <div className="row" style={{ marginBottom: 12 }}>
          <span className={`status-dot status-${run.status}`} /><h2 style={{ margin: 0 }} className="grow">{run.flowName}</h2>
          <Seg value={tab} onChange={setTab} options={[['result', 'Resultado'], ['steps', `Passos (${run.steps?.length ?? 0})`]]} />
        </div>
        <div className="faint" style={{ marginBottom: 12 }}>{statusLabel[run.status]} · {new Date(run.createdAt).toLocaleString('pt-BR')}{run.finishedAt ? ` · ${Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt ?? run.createdAt)) / 1000)} s` : ''}</div>
        {tab === 'result' ? (
          editing !== null
            ? <><textarea className="input" rows={16} value={editing} onChange={(e) => setEditing(e.target.value)} />
                <div className="modal-actions"><button className="btn" onClick={() => setEditing(null)}>Cancelar</button><button className="btn primary" onClick={async () => { await patch(`/runs/${id}`, { editedResult: editing }); setEditing(null); reload(); }}>Salvar</button></div></>
            : <>{run.error && <div className="mini-card" style={{ color: 'var(--danger)', marginBottom: 10, whiteSpace: 'pre-wrap' }}>{run.error}</div>}<Markdown text={resultText(run)} /></>
        ) : (
          <div>{run.steps?.map((s: any) => (
            <details key={s.id} className="mini-card" style={{ marginBottom: 6 }}>
              <summary className="row" style={{ cursor: 'default' }}><span className={`status-dot status-${s.status}`} /><b className="grow">{s.nodeName}</b><span className="faint">{s.nodeType}</span></summary>
              {s.error && <pre style={{ color: 'var(--danger)', whiteSpace: 'pre-wrap' }}>{s.error}</pre>}
              {s.log && <pre style={{ fontSize: 11.5, whiteSpace: 'pre-wrap', maxHeight: 200, overflow: 'auto' }}>{s.log}</pre>}
              <pre style={{ fontSize: 11.5, whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto' }}>{JSON.stringify(s.output, null, 2)}</pre>
            </details>
          ))}</div>
        )}
        <div className="modal-actions">
          {(run.status === 'running' || run.status === 'waiting' || run.status === 'queued') && <button className="btn danger" onClick={() => post(`/runs/${id}/cancel`)}><Square />Cancelar</button>}
          {(run.status === 'error' || run.status === 'interrupted') && <button className="btn" onClick={() => post(`/runs/${id}/retry`)}><RotateCw />Tentar de novo</button>}
          {tab === 'result' && editing === null && <button className="btn" onClick={() => setEditing(resultText(run))}><Pencil />Editar</button>}
          <button className="btn" onClick={() => { navigator.clipboard.writeText(resultText(run)); ui.toast('Copiado'); }}><Copy />Copiar</button>
          <button className="btn primary" onClick={onClose}>Fechar</button>
        </div>
      </>}
    </Modal>
  );
}

// ── Agents ──────────────────────────────────────────────────────────────
export function AgentsView() {
  const { data: flows, reload } = useFetch<Flow[]>('/flows', ['flows.changed', 'run.finished']);
  const { data: runs } = useFetch<Run[]>('/runs?limit=200', ['run.']);
  const agents = (flows ?? []).filter((f) => f.kind === 'bot');
  const lastRun = (id: string) => runs?.find((r) => r.flowId === id);
  const create = async () => {
    const ai: FlowNode = { id: uuidv7(), type: 'ai.claude', name: 'Claude', position: { x: 0, y: 0 }, config: { prompt: '', richOutput: true } };
    const trig: FlowNode = { id: uuidv7(), type: 'trigger.manual', name: 'Manual', position: { x: 0, y: 0 }, config: {} };
    const out: FlowNode = { id: uuidv7(), type: 'human.result', name: 'Resultado', position: { x: 0, y: 0 }, config: {} };
    const g = compileAgent({ id: '', name: 'Novo agente', description: '', enabled: true, prompt: '', ai, triggers: [trig], approval: null, outputs: [out], settings: {} });
    const f = await post<Flow>('/flows', { name: 'Novo agente', description: '', kind: 'bot', enabled: false, ...g });
    ui.go({ view: 'agent', id: f.id });
    reload();
  };
  return (
    <>
      <PageHead title="Agentes" sub="Assistentes com um prompt, gatilhos e saídas"><button className="btn primary" onClick={create}><Plus />Novo agente</button></PageHead>
      <div className="page">
        <div className="cards">
          {agents.map((a) => {
            const shape = agentShape(a.nodes as any);
            const r = lastRun(a.id);
            return (
              <div key={a.id} className="tile" onClick={() => ui.go({ view: 'agent', id: a.id })}>
                <div className="ttl"><span className="avatar"><Bot size={18} /></span><span className="grow ellipsis">{a.name}</span>
                  <span onClick={(e) => e.stopPropagation()}><Switch on={a.enabled} onChange={async (v) => { await patch(`/flows/${a.id}`, { enabled: v }); reload(); }} /></span></div>
                <div className="desc">{a.description || (shape?.ai.config.prompt ?? '').slice(0, 110) || 'Sem descrição'}</div>
                <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>{shape?.triggers.map((t) => <span key={t.id} className="chip">{triggerLabel(t as any)}</span>)}</div>
                <div className="foot">
                  {r && <span className="faint row" style={{ fontSize: 12, gap: 5 }}><span className={`status-dot status-${r.status}`} />{ago(r.createdAt)}</span>}
                  <button className="btn sm" style={{ marginLeft: 'auto' }} onClick={(e) => { e.stopPropagation(); runNow(a); }}><Play />Executar</button>
                </div>
              </div>
            );
          })}
        </div>
        {flows && !agents.length && <Empty icon={<Bot />} title="Nenhum agente" hint="Crie um agente para automatizar resumos, relatórios e rotinas." />}
      </div>
    </>
  );
}

const TRIGGER_TYPES: [string, string][] = [['trigger.manual', 'Manual'], ['trigger.schedule', 'Agendado (cron)'], ['trigger.webhook', 'Webhook'], ['trigger.file', 'Arquivo/pasta'], ['trigger.email', 'E-mail']];

export function AgentEditor({ id }: { id: string }) {
  const meta = useMeta();
  const { data: flow } = useFetch<Flow>(`/flows/${id}`);
  const [f, setF] = useState<Flow | null>(null);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { if (flow) setF(flow); }, [flow]);
  const prompts = useData(() => rows('prompts').sort((a, b) => a.name.localeCompare(b.name)), []);
  if (!f) return <div className="empty">Carregando…</div>;
  const shape = agentShape(f.nodes as any);
  if (!shape) return <div className="page"><PageHead title={f.name} /><Empty title="Este agente virou um fluxo" hint="Abra em Fluxos para editar o grafo." /><button className="btn" onClick={() => ui.go({ view: 'flow', id })}>Abrir no editor de fluxos</button></div>;
  const ai = shape.ai as FlowNode;
  const update = (patchShape: Partial<{ ai: FlowNode; triggers: FlowNode[]; approval: FlowNode | null; outputs: FlowNode[] }>, rest: Partial<Flow> = {}) => {
    const s = { ...shape, ...patchShape } as any;
    const g = compileAgent({ id, name: f.name, description: f.description, enabled: f.enabled, prompt: s.ai.config.prompt ?? '', ai: s.ai, triggers: s.triggers, approval: s.approval, outputs: s.outputs, settings: f.settings });
    setF({ ...f, ...rest, nodes: g.nodes as any, edges: g.edges as any }); setDirty(true);
  };
  const aiDef = nodeDef(meta, ai.type);
  const save = async () => { await put(`/flows/${id}`, f); setDirty(false); ui.toast('Agente salvo'); };
  return (
    <>
      <PageHead title={<input className="note-title" style={{ fontSize: 30, marginBottom: 0 }} value={f.name} onChange={(e) => { setF({ ...f, name: e.target.value }); setDirty(true); }} />} sub={<input className="input" style={{ border: 0, padding: 0, height: 22, background: 'transparent' }} placeholder="Descrição" value={f.description} onChange={(e) => { setF({ ...f, description: e.target.value }); setDirty(true); }} />}>
        <Switch on={f.enabled} onChange={(v) => { setF({ ...f, enabled: v }); setDirty(true); }} />
        <button className="btn" onClick={() => runNow(f)}><Play />Executar</button>
        <button className="btn" onClick={() => ui.go({ view: 'flow', id })}><Workflow />Ver como fluxo</button>
        <button className="btn danger" onClick={async () => { if (await native.confirm('Excluir este agente?')) { await del(`/flows/${id}`); ui.go({ view: 'agents' }); } }}><Trash2 /></button>
        <button className="btn primary" disabled={!dirty} onClick={save}>Salvar</button>
      </PageHead>
      <div className="page"><div className="grid2">
        <div>
          <div className="section-head"><h3>Prompt</h3>
            {prompts.length > 0 && <select className="chip right" value="" onChange={(e) => { const p = prompts.find((x) => x.id === e.target.value); if (p) update({ ai: { ...ai, config: { ...ai.config, prompt: p.body } } }); }}><option value="">Usar da biblioteca…</option>{prompts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</div>
          <textarea className="input" rows={16} style={{ fontSize: 13.5, lineHeight: 1.55 }} value={ai.config.prompt ?? ''} placeholder="O que o agente deve fazer? Use {{trigger.body}}, {{date}}…" onChange={(e) => update({ ai: { ...ai, config: { ...ai.config, prompt: e.target.value } } })} />
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn sm" onClick={async () => { const id2 = uuidv7(); await mutate([upsert('prompts', id2, { name: f.name, description: '', body: ai.config.prompt ?? '', source_type: 'agent', source_id: id })]); ui.toast('Salvo na biblioteca de prompts'); }}><BookText />Salvar na biblioteca</button>
          </div>
          <div className="section-head" style={{ marginTop: 22 }}><h3>Modelo e ferramentas</h3>
            <select className="chip right" value={ai.type} onChange={(e) => update({ ai: { ...ai, type: e.target.value, name: nodeDef(meta, e.target.value)?.label ?? ai.name } })}>{meta?.nodeTypes.filter((n) => n.category === 'ai').map((n) => <option key={n.type} value={n.type}>{n.label}</option>)}</select></div>
          {aiDef && <Fields fields={aiDef.fields.filter((x) => x.key !== 'prompt')} value={ai.config} onChange={(c) => update({ ai: { ...ai, config: c } })} />}
        </div>
        <div>
          <div className="section-head"><h3>Gatilhos</h3>
            <select className="chip right" value="" onChange={(e) => { if (!e.target.value) return; const t: FlowNode = { id: uuidv7(), type: e.target.value, name: TRIGGER_TYPES.find(([v]) => v === e.target.value)?.[1] ?? e.target.value, position: { x: 0, y: 0 }, config: e.target.value === 'trigger.schedule' ? { cron: '0 8 * * 1-5' } : {} }; update({ triggers: [...shape.triggers as any, t] }); }}>
              <option value="">+ Adicionar</option>{TRIGGER_TYPES.filter(([v]) => meta?.nodeTypes.some((n) => n.type === v) ?? true).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
          {(shape.triggers as FlowNode[]).map((t, i) => (
            <div key={t.id} className="mini-card" style={{ marginBottom: 8 }}>
              <div className="row"><Zap size={14} color="var(--accent)" /><b className="grow">{nodeDef(meta, t.type)?.label ?? t.type}</b>
                <button className="icon-btn" onClick={() => update({ triggers: (shape.triggers as FlowNode[]).filter((x) => x.id !== t.id) })}><Trash2 /></button></div>
              {nodeDef(meta, t.type) && <Fields fields={nodeDef(meta, t.type)!.fields} value={t.config} onChange={(c) => { const ts = [...shape.triggers as FlowNode[]]; ts[i] = { ...t, config: c }; update({ triggers: ts }); }} />}
            </div>
          ))}
          <div className="section-head" style={{ marginTop: 18 }}><h3>Aprovação antes de agir</h3>
            <span className="right"><Switch on={!!shape.approval} onChange={(v) => update({ approval: v ? { id: uuidv7(), type: 'human.approval', name: 'Aprovação', position: { x: 0, y: 0 }, config: { title: `Aprovar ${f.name}?` } } : null })} /></span></div>
          <div className="section-head" style={{ marginTop: 18 }}><h3>Saídas</h3>
            <select className="chip right" value="" onChange={(e) => { if (!e.target.value) return; update({ outputs: [...shape.outputs as any, { id: uuidv7(), type: e.target.value, name: nodeDef(meta, e.target.value)?.label ?? e.target.value, position: { x: 0, y: 0 }, config: {} }] }); }}>
              <option value="">+ Adicionar</option>{['human.result', 'human.notify', 'system.file', 'output.slack', 'output.email'].filter((t) => meta?.nodeTypes.some((n) => n.type === t) ?? true).map((t) => <option key={t} value={t}>{nodeDef(meta, t)?.label ?? t}</option>)}</select></div>
          {(shape.outputs as FlowNode[]).map((o, i) => (
            <div key={o.id} className="mini-card" style={{ marginBottom: 8 }}>
              <div className="row"><b className="grow">{nodeDef(meta, o.type)?.label ?? o.type}</b><button className="icon-btn" onClick={() => update({ outputs: (shape.outputs as FlowNode[]).filter((x) => x.id !== o.id) })}><Trash2 /></button></div>
              {nodeDef(meta, o.type) && <Fields fields={nodeDef(meta, o.type)!.fields} value={o.config} onChange={(c) => { const os = [...shape.outputs as FlowNode[]]; os[i] = { ...o, config: c }; update({ outputs: os }); }} />}
            </div>
          ))}
          <div className="section-head" style={{ marginTop: 18 }}><h3>Execuções</h3></div>
          <AgentRuns id={id} />
        </div>
      </div></div>
    </>
  );
}

function AgentRuns({ id }: { id: string }) {
  const { data } = useFetch<Run[]>(`/runs?flowId=${id}&limit=10`, ['run.']);
  return <>{(data ?? []).map((r) => <RunLine key={r.id} r={r} />)}{!data?.length && <div className="faint" style={{ padding: 6 }}>Ainda não executou.</div>}</>;
}

// ── Flows list ──────────────────────────────────────────────────────────
export function FlowsView() {
  const { data: flows, reload } = useFetch<Flow[]>('/flows', ['flows.changed']);
  const items = (flows ?? []).filter((f) => f.kind !== 'bot');
  const create = async () => { const f = await post<Flow>('/flows', { name: 'Novo fluxo', kind: 'flow', enabled: false, nodes: [{ id: uuidv7(), type: 'trigger.manual', name: 'Manual', position: { x: 80, y: 200 }, config: {} }], edges: [] }); ui.go({ view: 'flow', id: f.id }); };
  return (
    <>
      <PageHead title="Fluxos" sub="Automações em grafo: gatilhos, passos, condições e loops"><button className="btn primary" onClick={create}><Plus />Novo fluxo</button></PageHead>
      <div className="page"><div className="cards">
        {items.map((f) => (
          <div key={f.id} className="tile" onClick={() => ui.go({ view: 'flow', id: f.id })}>
            <div className="ttl"><span className="avatar"><Workflow size={18} /></span><span className="grow ellipsis">{f.name}</span>
              <span onClick={(e) => e.stopPropagation()}><Switch on={f.enabled} onChange={async (v) => { await patch(`/flows/${f.id}`, { enabled: v }); reload(); }} /></span></div>
            <div className="desc">{f.description || `${f.nodes.length} passos`}</div>
            <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>{f.nodes.filter((n) => n.type.startsWith('trigger.')).map((t) => <span key={t.id} className="chip">{triggerLabel(t)}</span>)}</div>
            <div className="foot"><button className="btn sm" style={{ marginLeft: 'auto' }} onClick={(e) => { e.stopPropagation(); runNow(f); }}><Play />Executar</button></div>
          </div>
        ))}
      </div>{flows && !items.length && <Empty icon={<Workflow />} title="Nenhum fluxo" />}</div>
    </>
  );
}

// ── Prompts (synced library) ────────────────────────────────────────────
export function PromptsView() {
  const items = useData(() => rows('prompts').sort((a, b) => a.name.localeCompare(b.name)), []);
  const [sel, setSel] = useState<string | null>(null);
  const cur = items.find((p) => p.id === sel) ?? items[0];
  const [draft, setDraft] = useState<{ name: string; description: string; body: string } | null>(null);
  useEffect(() => { if (cur) setDraft({ name: cur.name, description: cur.description, body: cur.body }); }, [cur?.id, cur?.updated_at]);
  return (
    <div className="notes-layout">
      <div className="notes-list">
        <div className="row" style={{ padding: '14px 6px 10px' }}><b className="grow" style={{ fontSize: 17 }}>Prompts</b>
          <button className="icon-btn" onClick={async () => { const id = uuidv7(); await mutate([upsert('prompts', id, { name: 'Novo prompt', description: '', body: '', source_type: null, source_id: null })]); setSel(id); }}><Plus /></button></div>
        {items.map((p) => <div key={p.id} className={`note-item ${p.id === cur?.id ? 'active' : ''}`} onClick={() => setSel(p.id)}><div className="t ellipsis">{p.name}</div><div className="p">{p.description || p.body.slice(0, 90)}</div></div>)}
        {!items.length && <Empty title="Biblioteca vazia" />}
      </div>
      <div className="page" style={{ paddingTop: 30 }}>
        {cur && draft ? <>
          <input className="note-title" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <input className="input" placeholder="Descrição" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
          <textarea className="input" rows={22} style={{ marginTop: 12, fontSize: 13.5, lineHeight: 1.55 }} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn danger" onClick={() => mutate([remove('prompts', cur.id)])}><Trash2 />Excluir</button>
            <button className="btn" onClick={() => { navigator.clipboard.writeText(draft.body); ui.toast('Copiado'); }}><Copy />Copiar</button>
            <button className="btn" onClick={() => { ui.toggleAI(true); window.dispatchEvent(new CustomEvent('ai:prompt', { detail: draft.body })); }}><Sparkles />Usar no chat</button>
            <div className="grow" />
            <button className="btn primary" onClick={() => mutate([upsert('prompts', cur.id, draft)]).then(() => ui.toast('Prompt salvo'))}>Salvar</button>
          </div>
        </> : null}
      </div>
    </div>
  );
}

// ── Skills ──────────────────────────────────────────────────────────────
export function SkillsView() {
  const { data, reload } = useFetch<any[]>('/skills', ['skills.changed']);
  const [edit, setEdit] = useState<any | null>(null);
  return (
    <>
      <PageHead title="Skills" sub="Instruções reutilizáveis que os agentes e o chat podem usar"><button className="btn primary" onClick={() => setEdit({ name: '', description: '', instructions: '' })}><Plus />Nova skill</button></PageHead>
      <div className="page"><div className="cards">
        {(data ?? []).map((s) => <div key={s.id} className="tile" onClick={() => setEdit(s)}><div className="ttl"><span className="avatar"><Wand2 size={17} /></span>{s.name}</div><div className="desc">{s.description || s.instructions?.slice(0, 120)}</div></div>)}
      </div>{data && !data.length && <Empty title="Nenhuma skill" />}</div>
      {edit && <Modal title={edit.id ? 'Editar skill' : 'Nova skill'} onClose={() => setEdit(null)} width={680}>
        <input className="input" placeholder="Nome" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
        <label className="label">Descrição</label><input className="input" value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} />
        <label className="label">Instruções</label><textarea className="input" rows={14} value={edit.instructions} onChange={(e) => setEdit({ ...edit, instructions: e.target.value })} />
        <div className="modal-actions">
          {edit.id && <button className="btn danger" style={{ marginRight: 'auto' }} onClick={async () => { await del(`/skills/${edit.id}`); setEdit(null); reload(); }}>Excluir</button>}
          <button className="btn" onClick={() => setEdit(null)}>Cancelar</button>
          <button className="btn primary" onClick={async () => { edit.id ? await put(`/skills/${edit.id}`, edit) : await post('/skills', edit); setEdit(null); reload(); }}>Salvar</button>
        </div>
      </Modal>}
    </>
  );
}

// ── Runs / Pending / Approvals ──────────────────────────────────────────
export function RunsView() {
  const [filter, setFilter] = useState<'all' | 'unseen' | 'error'>('all');
  const path = filter === 'unseen' ? '/runs?unseen=1&limit=100' : filter === 'error' ? '/runs?status=error&limit=100' : '/runs?limit=150';
  const { data } = useFetch<Run[]>(path, ['run.', 'runs.'], [filter]);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <PageHead title="Execuções" sub="Histórico e resultados dos agentes e fluxos">
        <Seg value={filter} onChange={setFilter} options={[['all', 'Todas'], ['unseen', 'Pendentes'], ['error', 'Erros']]} />
        {filter === 'unseen' && <button className="btn sm" onClick={() => post('/runs/seen-all')}>Marcar todas como vistas</button>}
      </PageHead>
      <div className="page">
        <table className="table"><thead><tr><th style={{ width: 20 }} /><th>Agente / fluxo</th><th>Gatilho</th><th>Status</th><th>Quando</th><th>Duração</th></tr></thead>
          <tbody>{(data ?? []).map((r) => (
            <tr key={r.id} className="click" onClick={() => setOpen(r.id)}>
              <td><span className={`status-dot status-${r.status}`} style={{ display: 'inline-block' }} /></td>
              <td><b>{r.flowName}</b>{!r.seenAt && r.status === 'success' && <span className="pill" style={{ marginLeft: 6, background: 'var(--accent-soft)', color: 'var(--accent)' }}>novo</span>}</td>
              <td className="muted">{String(r.trigger?.type ?? '').replace('trigger.', '')}</td>
              <td>{statusLabel[r.status] ?? r.status}</td>
              <td className="muted">{ago(r.createdAt)}</td>
              <td className="muted">{r.finishedAt ? `${Math.round((Date.parse(r.finishedAt) - Date.parse(r.startedAt ?? r.createdAt)) / 1000)} s` : '–'}</td>
            </tr>
          ))}</tbody></table>
        {data && !data.length && <Empty title="Nada aqui" />}
      </div>
      {open && <RunDetail id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

export function ApprovalsView() {
  const { data, reload } = useFetch<any[]>('/approvals?status=pending', ['approval.']);
  const decisions = (data ?? []).filter((a) => a.kind !== 'result');
  const results = (data ?? []).filter((a) => a.kind === 'result');
  const dismissAll = async () => {
    if (!(await native.confirm(`Dispensar ${results.length} resultado(s)? Eles continuam no histórico de execuções.`, 'Dispensar'))) return;
    await Promise.all(results.map((a) => post(`/approvals/${a.id}/respond`, { dismiss: true }).catch(() => {})));
    reload();
  };
  return (
    <>
      <PageHead title="Aprovações" sub="Agentes esperando a sua decisão" />
      <div className="page">
        {decisions.map((a) => <ApprovalCard key={a.id} a={a} onDone={reload} />)}
        {data && !decisions.length && <Empty icon={<CheckCircle2 />} title="Nenhuma decisão pendente" />}
        {results.length > 0 && (
          <div className="section">
            <div className="section-head row"><span className="grow">Resultados não vistos <span className="faint">{results.length}</span></span>
              <button className="btn sm" onClick={dismissAll}>Dispensar todos</button></div>
            {results.map((a) => <ResultLine key={a.id} a={a} onDone={reload} />)}
          </div>
        )}
      </div>
    </>
  );
}

function ResultLine({ a, onDone }: { a: any; onDone?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`tile result-line ${open ? 'open' : ''}`} style={{ marginBottom: 8 }}>
      <div className="ttl" style={{ cursor: 'pointer' }} onClick={() => setOpen(!open)}>
        <ChevronRight size={15} className="chev" />{a.title}
        <span className="faint" style={{ marginLeft: 'auto', fontWeight: 400, fontSize: 12 }}>{ago(a.createdAt)}</span>
        <button className="btn sm" onClick={(e) => { e.stopPropagation(); post(`/approvals/${a.id}/respond`, { dismiss: true }).then(onDone); }}>OK</button>
      </div>
      {a.message && (open ? <Markdown text={a.message} /> : <div className="desc clamp2" onClick={() => setOpen(true)}>{a.message.replace(/[#*`>_|-]+/g, ' ').replace(/\s+/g, ' ').slice(0, 240)}</div>)}
    </div>
  );
}

export function ApprovalCard({ a, onDone }: { a: any; onDone?: () => void }) {
  const [values, setValues] = useState<Record<string, any>>({});
  const [comment, setComment] = useState('');
  const respond = async (approved: boolean) => { await post(`/approvals/${a.id}/respond`, { approved, values, comment }); onDone?.(); };
  return (
    <div className="tile" style={{ marginBottom: 12 }}>
      <div className="ttl"><Clock size={16} color="#F5A524" />{a.title}<span className="faint" style={{ marginLeft: 'auto', fontWeight: 400, fontSize: 12 }}>{ago(a.createdAt)}</span></div>
      {a.message && <Markdown text={a.message} />}
      {a.fields?.length > 0 && <Fields fields={a.fields} value={values} onChange={setValues} />}
      {a.kind !== 'result' && <input className="input" placeholder="Comentário (opcional)" value={comment} onChange={(e) => setComment(e.target.value)} />}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        {a.kind === 'result' ? <button className="btn primary" onClick={() => post(`/approvals/${a.id}/respond`, { dismiss: true }).then(onDone)}>OK</button> : <>
          <button className="btn danger" onClick={() => respond(false)}><XCircle />Rejeitar</button>
          <button className="btn primary" onClick={() => respond(true)}><CheckCircle2 />{a.kind === 'form' ? 'Enviar' : 'Aprovar'}</button></>}
      </div>
    </div>
  );
}

// ── Integrations ────────────────────────────────────────────────────────
export function IntegrationsView() {
  const meta = useMeta();
  const { data, reload } = useFetch<any[]>('/integrations', ['integrations.changed']);
  const [edit, setEdit] = useState<any | null>(null);
  const def = edit ? meta?.integrationTypes.find((t) => t.type === edit.type) : null;
  return (
    <>
      <PageHead title="Integrações" sub="Agentes de IA, serviços e contas (segredos ficam no Keychain)">
        <button className="btn" onClick={async () => { await post('/integrations/detect'); reload(); ui.toast('Procurando integrações instaladas…'); }}>Detectar</button>
        <select className="btn primary" value="" onChange={(e) => e.target.value && setEdit({ type: e.target.value, name: '', config: {}, secretValues: {} })}><option value="">+ Adicionar</option>{meta?.integrationTypes.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}</select>
      </PageHead>
      <div className="page"><div className="cards">
        {(data ?? []).map((it) => (
          <div key={it.id} className="tile" onClick={() => setEdit({ ...it, secretValues: {} })}>
            <div className="ttl"><span className="avatar"><Plug size={17} /></span><span className="grow">{it.name}</span><span className={`status-dot ${it.status === 'ok' ? 'status-success' : it.status === 'unknown' ? 'status-cancelled' : 'status-error'}`} /></div>
            <div className="desc">{meta?.integrationTypes.find((t) => t.type === it.type)?.label ?? it.type}{it.info ? ` · ${it.info}` : ''}</div>
            <div className="foot"><button className="btn sm" style={{ marginLeft: 'auto' }} onClick={async (e) => { e.stopPropagation(); await post(`/integrations/${it.id}/test`); reload(); }}>Testar</button></div>
          </div>
        ))}
      </div></div>
      {edit && <Modal title={edit.id ? edit.name : `Nova: ${def?.label ?? edit.type}`} onClose={() => setEdit(null)} width={600}>
        <label className="label" style={{ marginTop: 0 }}>Nome</label><input className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
        {def?.fields && <Fields fields={def.fields} value={{ ...edit.config, ...edit.secretValues }} onChange={(v) => {
          const secrets = Object.fromEntries(def.fields!.filter((f) => f.secret).map((f) => [f.key, v[f.key]]).filter(([, x]) => x));
          const config = Object.fromEntries(Object.entries(v).filter(([k]) => !def.fields!.find((f) => f.key === k)?.secret));
          setEdit({ ...edit, config, secretValues: secrets });
        }} />}
        {edit.secrets?.length > 0 && <div className="faint" style={{ marginTop: 8, fontSize: 12 }}>Segredos guardados no Keychain: {edit.secrets.join(', ')} (deixe em branco para manter).</div>}
        <div className="modal-actions">
          {edit.id && <button className="btn danger" style={{ marginRight: 'auto' }} onClick={async () => { await del(`/integrations/${edit.id}`); setEdit(null); reload(); }}>Excluir</button>}
          <button className="btn" onClick={() => setEdit(null)}>Cancelar</button>
          <button className="btn primary" onClick={async () => { try { edit.id ? await put(`/integrations/${edit.id}`, edit) : await post('/integrations', edit); setEdit(null); reload(); } catch (e: any) { ui.toast(e.message); } }}>Salvar e testar</button>
        </div>
      </Modal>}
    </>
  );
}
export { get };

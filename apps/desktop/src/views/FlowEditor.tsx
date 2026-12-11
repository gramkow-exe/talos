// Graph editor for flows (port of FlowEditor.swift) on React Flow.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ReactFlow, Background, Controls, MiniMap, Handle, Position, type Node, type Edge, type NodeChangeset, type EdgeChangeset, type Connection } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Play, Save, Trash2, Plus, ArrowLeft, Power } from 'lucide-react';
import { uuidv7 } from '@talos/core';
import { del, put } from '../lib/api.ts';
import { native } from '../lib/native.ts';
import { nodeDef, useFetch, useMeta, type Flow, type FlowNode, type NodeDef } from '../lib/automation.ts';
import { Fields } from '../components/Fields.tsx';
import { Switch } from '../components/ui.tsx';
import { ui } from '../lib/ui-state.ts';
import { runNow } from './Automation.tsx';

const CAT_COLOR: Record<string, string> = { trigger: '#F2542D', ai: '#8B5CF6', browser: '#3B82F6', http: '#14B8A6', system: '#737373', logic: '#F5A524', human: '#22A06B', output: '#EC4899' };
const CAT_LABEL: Record<string, string> = { trigger: 'Gatilhos', ai: 'IA', browser: 'Navegador', http: 'HTTP', system: 'Sistema', logic: 'Lógica', human: 'Humano', output: 'Saídas' };

function outputsOf(def: NodeDef | undefined, n: FlowNode): string[] {
  if (!def) return ['out'];
  const base = def.outputs ?? (def.category === 'output' ? [] : ['out']);
  if (def.dynamicOutputs) {
    const v = n.config[def.dynamicOutputs.field];
    const dyn = Array.isArray(v) ? v.map((c: any) => String(c?.value ?? c?.label ?? c)) : [];
    return [...dyn, ...(def.dynamicOutputs.extra ?? [])];
  }
  return base;
}

function TalosNode({ data, selected }: { data: any; selected: boolean }) {
  const n: FlowNode = data.node; const def: NodeDef | undefined = data.def;
  const outs = outputsOf(def, n);
  const color = CAT_COLOR[def?.category ?? 'system'];
  return (
    <div className={`flow-node ${selected ? 'sel' : ''} ${n.disabled ? 'off' : ''}`} style={{ borderTop: `3px solid ${color}` }}>
      {def?.category !== 'trigger' && <Handle type="target" position={Position.Left} style={{ background: color }} />}
      <div className="k" style={{ color }}>{def?.label ?? n.type}</div>
      <div className="n">{n.name}</div>
      {outs.map((p, i) => (
        <div key={p} style={{ position: 'relative', textAlign: 'right', fontSize: 10.5, color: 'var(--text-faint)', marginTop: i === 0 ? 4 : 0, height: outs.length > 1 ? 16 : 0 }}>
          {outs.length > 1 && p}
          <Handle id={p} type="source" position={Position.Right} style={{ background: color, top: outs.length > 1 ? 8 : undefined }} />
        </div>
      ))}
    </div>
  );
}
const nodeTypes = { talos: TalosNode };

export function FlowEditor({ id }: { id: string }) {
  const meta = useMeta();
  const { data: flow } = useFetch<Flow>(`/flows/${id}`);
  const [f, setF] = useState<Flow | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [palette, setPalette] = useState(false);
  useEffect(() => { if (flow) setF(flow); }, [flow]);

  const nodes: Node[] = useMemo(() => (f?.nodes ?? []).map((n) => ({ id: n.id, type: 'talos', position: n.position, data: { node: n, def: nodeDef(meta, n.type) }, selected: n.id === sel })), [f, meta, sel]);
  const edges: Edge[] = useMemo(() => (f?.edges ?? []).map((e) => ({ id: e.id, source: e.from, sourceHandle: e.fromPort, target: e.to, animated: false, style: { strokeWidth: 1.6 } })), [f]);
  const change = (p: Partial<Flow>) => { setF((x) => (x ? { ...x, ...p } : x)); setDirty(true); };

  const onNodesChange = useCallback((cs: NodeChangeset<Node>) => {
    const next = cs.applyTo(nodes);
    const pos = new Map(next.map((n) => [n.id, n.position]));
    setF((cur) => {
      if (!cur) return cur;
      const changed = cur.nodes.some((n) => !pos.has(n.id) || pos.get(n.id)!.x !== n.position.x || pos.get(n.id)!.y !== n.position.y);
      if (!changed) return cur;
      setDirty(true);
      return { ...cur, nodes: cur.nodes.filter((n) => pos.has(n.id)).map((n) => ({ ...n, position: pos.get(n.id)! })), edges: cur.edges.filter((e) => pos.has(e.from) && pos.has(e.to)) };
    });
  }, [nodes]);
  const onEdgesChange = useCallback((cs: EdgeChangeset<Edge>) => {
    const keep = new Set(cs.applyTo(edges).map((e) => e.id));
    setF((cur) => { if (!cur || cur.edges.every((e) => keep.has(e.id))) return cur; setDirty(true); return { ...cur, edges: cur.edges.filter((e) => keep.has(e.id)) }; });
  }, [edges]);
  const onConnect = useCallback((c: Connection) => {
    setF((cur) => cur && ({ ...cur, edges: [...cur.edges, { id: `e_${uuidv7()}`, from: c.source!, fromPort: c.sourceHandle ?? 'out', to: c.target! }] }));
    setDirty(true);
  }, []);

  if (!f) return <div className="empty">Carregando…</div>;
  const selNode = f.nodes.find((n) => n.id === sel);
  const selDef = selNode ? nodeDef(meta, selNode.type) : undefined;
  const addNode = (type: string) => {
    const def = nodeDef(meta, type);
    const n: FlowNode = { id: uuidv7(), type, name: def?.label ?? type, position: { x: 120 + f.nodes.length * 40, y: 120 + f.nodes.length * 30 }, config: Object.fromEntries((def?.fields ?? []).filter((x) => x.default !== undefined).map((x) => [x.key, x.default])) };
    change({ nodes: [...f.nodes, n] }); setSel(n.id); setPalette(false);
  };
  const save = async () => { await put(`/flows/${id}`, f); setDirty(false); ui.toast('Fluxo salvo'); };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      <div className="page-head slim" style={{ position: 'static', alignItems: 'center', paddingBottom: 12, borderBottom: '1px solid var(--divider)' }}>
        <button className="icon-btn" onClick={() => ui.go({ view: f.kind === 'bot' ? 'agents' : 'flows' })}><ArrowLeft /></button>
        <input className="note-title" style={{ fontSize: 22, margin: 0, flex: 1 }} value={f.name} onChange={(e) => change({ name: e.target.value })} />
        <Switch on={f.enabled} onChange={(v) => change({ enabled: v })} />
        <button className="btn" onClick={() => setPalette(!palette)}><Plus />Passo</button>
        <button className="btn" onClick={() => runNow(f)}><Play />Executar</button>
        <button className="btn danger" onClick={async () => { if (await native.confirm('Excluir este fluxo?')) { await del(`/flows/${id}`); ui.go({ view: 'flows' }); } }}><Trash2 /></button>
        <button className="btn primary" disabled={!dirty} onClick={save}><Save />Salvar</button>
      </div>
      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <div className="flow-wrap" style={{ flex: 1 }}>
          <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect}
            onNodeClick={(_, n) => setSel(n.id)} onPaneClick={() => setSel(null)} fitView proOptions={{ hideAttribution: true }} deleteKeyCode={['Backspace', 'Delete']}>
            <Background gap={22} size={1.2} />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable style={{ borderRadius: 12 }} />
          </ReactFlow>
          {palette && meta && (
            <div className="popover" style={{ position: 'absolute', top: 12, left: 12, width: 280, maxHeight: '80%', overflow: 'auto' }}>
              {Object.keys(CAT_LABEL).map((cat) => {
                const items = meta.nodeTypes.filter((n) => n.category === cat);
                if (!items.length) return null;
                return <div key={cat}><div className="label" style={{ margin: '8px 8px 4px', color: CAT_COLOR[cat] }}>{CAT_LABEL[cat]}</div>
                  {items.map((n) => <button key={n.type} className="menu-item" onClick={() => addNode(n.type)}><span className="dot" style={{ background: CAT_COLOR[cat] }} />{n.label}</button>)}</div>;
              })}
            </div>
          )}
        </div>
        {selNode && (
          <div style={{ width: 340, borderLeft: '1px solid var(--divider)', overflowY: 'auto', padding: '16px 18px' }}>
            <div className="label" style={{ marginTop: 0, color: CAT_COLOR[selDef?.category ?? 'system'] }}>{selDef?.label ?? selNode.type}</div>
            <input className="input" style={{ fontWeight: 600 }} value={selNode.name} onChange={(e) => change({ nodes: f.nodes.map((n) => (n.id === selNode.id ? { ...n, name: e.target.value } : n)) })} />
            {selDef?.description && <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>{selDef.description}</div>}
            {selDef && <Fields fields={selDef.fields} value={selNode.config} onChange={(c) => change({ nodes: f.nodes.map((n) => (n.id === selNode.id ? { ...n, config: c } : n)) })} />}
            <div className="row" style={{ marginTop: 18 }}>
              <button className="btn sm" onClick={() => change({ nodes: f.nodes.map((n) => (n.id === selNode.id ? { ...n, disabled: !n.disabled } : n)) })}><Power />{selNode.disabled ? 'Ativar' : 'Desativar'}</button>
              {selDef?.category === 'trigger' && <button className="btn sm" onClick={() => runNow(f)}><Play />Testar</button>}
              <button className="btn sm danger" style={{ marginLeft: 'auto' }} onClick={() => { change({ nodes: f.nodes.filter((n) => n.id !== selNode.id), edges: f.edges.filter((e) => e.from !== selNode.id && e.to !== selNode.id) }); setSel(null); }}><Trash2 />Remover</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

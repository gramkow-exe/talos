// v1-compatible automation API (flows/agents run on the daemon engine) + small fetch hooks.
import { useCallback, useEffect, useState } from 'react';
import { get, onEvent } from './api.ts';

export interface FlowNode { id: string; type: string; name: string; position: { x: number; y: number }; config: Record<string, any>; disabled?: boolean }
export interface FlowEdge { id: string; from: string; fromPort: string; to: string }
export interface Flow { id: string; name: string; description: string; kind: 'bot' | 'flow'; enabled: boolean; nodes: FlowNode[]; edges: FlowEdge[]; settings: any; createdAt: string; updatedAt: string }
export interface FieldDef { key: string; label: string; type: string; required?: boolean; default?: any; options?: { value: string; label: string }[]; placeholder?: string; help?: string; integrationTypes?: string[]; secret?: boolean }
export interface NodeDef { type: string; category: string; label: string; icon?: string; description?: string; fields: FieldDef[]; inputs?: boolean; outputs?: string[]; dynamicOutputs?: { field: string; extra?: string[] } }
export interface Meta { version: string; nodeTypes: NodeDef[]; integrationTypes: { type: string; label: string; fields?: FieldDef[]; description?: string }[]; activeRuns: string[] }
export interface Run { id: string; flowId: string; flowName: string; status: string; trigger: any; output: any; error: string | null; createdAt: string; startedAt: string | null; finishedAt: string | null; seenAt: string | null; editedResult: string | null; steps?: any[] }

/** GET with refetch on matching live events. */
export function useFetch<T>(path: string | null, refetchOn: string[] = [], deps: unknown[] = []): { data: T | undefined; reload: () => void; error: string | null } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { if (path) get<T>(path).then((d) => { setData(d); setError(null); }).catch((e) => setError(e.message)); }, [path]);
  useEffect(() => { load(); }, [load, ...deps]);
  useEffect(() => {
    if (!refetchOn.length) return;
    let t: any;
    return onEvent((e) => { if (refetchOn.some((p) => e.type?.startsWith(p))) { clearTimeout(t); t = setTimeout(load, 150); } });
  }, [load, refetchOn.join()]);
  return { data, reload: load, error };
}

let metaCache: Meta | null = null;
export function useMeta() {
  const [m, setM] = useState<Meta | null>(metaCache);
  useEffect(() => { if (!metaCache) get<Meta>('/meta').then((x) => { metaCache = x; setM(x); }).catch(() => {}); }, []);
  return m;
}
export const nodeDef = (meta: Meta | null, type: string) => meta?.nodeTypes.find((n) => n.type === type);

export function resultText(run: Run): string {
  if (run.editedResult) return run.editedResult;
  const o = run.output;
  if (o == null) return run.error ?? '';
  if (typeof o === 'string') return o;
  return o.text ?? o.result ?? o.markdown ?? o.message ?? '```json\n' + JSON.stringify(o, null, 2) + '\n```';
}
export const statusLabel: Record<string, string> = { queued: 'Na fila', running: 'Executando', waiting: 'Aguardando', success: 'Concluído', error: 'Erro', cancelled: 'Cancelado', interrupted: 'Interrompido' };
export const ago = (iso: string | null) => {
  if (!iso) return '';
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return 'agora'; if (s < 3600) return `${Math.floor(s / 60)} min`; if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
};

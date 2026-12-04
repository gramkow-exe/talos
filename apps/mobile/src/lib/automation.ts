// Online-only automation helpers (runs/approvals live on the Mac).
import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { useDataVersion } from './store';

export interface Run { id: string; flowId: string; flowName: string; status: string; trigger: any; output: any; error: string | null; createdAt: string; startedAt: string | null; finishedAt: string | null; editedResult: string | null; steps?: Step[] }
export interface Step { id: string; nodeName: string; nodeType: string; status: string; output: any; error: string | null; log: string; startedAt: string; finishedAt: string | null }
export interface Field { key: string; label: string; type: string; required?: boolean; default?: any; options?: { value: string; label: string }[]; placeholder?: string; help?: string }
export interface Approval { id: string; runId: string; flowId: string; kind: 'approval' | 'form' | 'result'; title: string; message: string; fields: Field[]; status: string; createdAt: string }

/** Fetches from the Mac, refetching on automation events / data changes. */
export function useRemote<T>(path: string | null, initial: T) {
  const v = useDataVersion();
  const [data, setData] = useState<T>(initial);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    if (!path) return;
    setLoading(true);
    try { setData(await api<T>(path)); setError(null); }
    catch (e: any) { setError(e?.message ?? String(e)); }
    finally { setLoading(false); }
  }, [path]);
  useEffect(() => { load(); }, [load, v]);
  return { data, error, loading, reload: load };
}

export const runNow = (id: string) => api<Run>(`/v2/run/${encodeURIComponent(id)}`, { body: {} });
export const respond = (id: string, body: { approved?: boolean; values?: Record<string, unknown>; comment?: string; dismiss?: boolean }) => api(`/v2/approvals/${encodeURIComponent(id)}`, { body });

export function resultText(r: Run): string {
  if (r.editedResult) return r.editedResult;
  const o = r.output;
  if (o == null) return r.error ?? '';
  if (typeof o === 'string') return o;
  for (const k of ['markdown', 'result', 'text', 'message', 'body', 'content', 'summary']) if (typeof o[k] === 'string') return o[k];
  return '```json\n' + JSON.stringify(o, null, 2).slice(0, 4000) + '\n```';
}

export const statusLabel: Record<string, string> = {
  queued: 'Na fila', running: 'Executando', waiting: 'Aguardando', success: 'Concluída', error: 'Erro', cancelled: 'Cancelada', interrupted: 'Interrompida', skipped: 'Pulada',
};

export const statusColor = (s: string, t: { success: string; danger: string; textFaint: string }) =>
  (s === 'success' ? t.success : s === 'error' ? t.danger : s === 'running' || s === 'queued' ? '#3B82F6' : s === 'waiting' ? '#F5A524' : t.textFaint);

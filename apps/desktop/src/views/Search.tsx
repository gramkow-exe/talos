import { useEffect, useState } from 'react';
import { Search as SearchIcon, FileText, CheckCircle2 } from 'lucide-react';
import { get } from '../lib/api.ts';
import { useData } from '../lib/store.ts';
import { tasks } from '../lib/data.ts';
import { PageHead, Empty } from '../components/ui.tsx';
import { TaskRow } from '../components/TaskRow.tsx';
import { ui } from '../lib/ui-state.ts';

export function SearchView({ q: initial }: { q?: string }) {
  const [q, setQ] = useState(initial ?? '');
  const [hits, setHits] = useState<any[]>([]);
  useEffect(() => { const t = setTimeout(() => q.trim() ? get<any[]>(`/v2/search?q=${encodeURIComponent(q)}&limit=40`).then(setHits).catch(() => setHits([])) : setHits([]), 150); return () => clearTimeout(t); }, [q]);
  const ts = useData(() => (q.trim() ? tasks().filter((t) => t.title.toLowerCase().includes(q.toLowerCase())).slice(0, 30) : []), [q]);
  const notes = hits.filter((h) => h.entity_type === 'note');
  return (
    <>
      <PageHead title="Buscar" />
      <div className="page">
        <div className="row" style={{ background: 'var(--surface)', borderRadius: 12, padding: '0 12px', height: 42 }}><SearchIcon size={16} className="faint" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Notas, tarefas, transcrições…" style={{ border: 0, outline: 'none', background: 'transparent', flex: 1, fontSize: 15 }} /></div>
        {ts.length > 0 && <div className="section"><div className="section-head"><h3><CheckCircle2 size={14} /> Tarefas</h3><span className="meta">{ts.length}</span></div>{ts.map((t) => <TaskRow key={t.id} task={t} showList />)}</div>}
        {notes.length > 0 && <div className="section"><div className="section-head"><h3><FileText size={14} /> Notas</h3><span className="meta">{notes.length}</span></div>
          {notes.map((h) => <div key={h.entity_id} className="note-item" onClick={() => ui.go({ view: 'notes', id: h.entity_id })}><div className="t">{h.title || 'Sem título'}</div><div className="p">{String(h.snippet ?? '').replace(/«/g, '').replace(/»/g, '')}</div></div>)}</div>}
        {q && !ts.length && !notes.length && <Empty title="Nada encontrado" />}
      </div>
    </>
  );
}

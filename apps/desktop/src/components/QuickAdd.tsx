import { useMemo, useState } from 'react';
import { Plus, Calendar, Flag, Hash, Repeat, AlarmClock, Video } from 'lucide-react';
import { dayLabel } from '@talos/ui';
import { rruleLabel } from '@talos/core';
import { parseQuickAdd, quickAdd } from '../lib/data.ts';
import { ui } from '../lib/ui-state.ts';

/** "Adicionar tarefa" row with natural-language parsing preview (amanhã 9h, #tag, !2, todo dia, @lista). */
export function QuickAdd({ listId, due, placeholder = 'Adicionar tarefa' }: { listId?: string | null; due?: string | null; placeholder?: string }) {
  const [v, setV] = useState('');
  const p = useMemo(() => (v.trim() ? parseQuickAdd(v) : null), [v]);
  const submit = async () => {
    if (!v.trim()) return;
    const text = v; setV('');
    const r = await quickAdd(text, { listId, due });
    if (r.kind === 'event') ui.toast('Evento criado no calendário');
  };
  return (
    <div>
      <div className="add-row">
        <span className="plus"><Plus size={16} strokeWidth={2.5} /></span>
        <input value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') { setV(''); (e.target as HTMLInputElement).blur(); } }} />
      </div>
      {p && (p.due || p.priority || p.tags.length || p.rrule || p.listName) ? (
        <div className="nlp-preview">
          {p.isEvent && p.time && <span className="chip on"><Video />Evento</span>}
          {p.due && <span className="chip on"><Calendar />{dayLabel(p.due)}{p.time ? ` ${p.time}` : ''}</span>}
          {p.remindAt && !p.isEvent && <span className="chip"><AlarmClock />Lembrete</span>}
          {p.rrule && <span className="chip"><Repeat />{rruleLabel(p.rrule)}</span>}
          {p.priority > 0 && <span className="chip"><Flag />{['', 'Baixa', 'Média', 'Alta'][p.priority]}</span>}
          {p.tags.map((t) => <span key={t} className="chip"><Hash />{t}</span>)}
          {p.listName && <span className="chip">@{p.listName}</span>}
        </div>
      ) : null}
    </div>
  );
}

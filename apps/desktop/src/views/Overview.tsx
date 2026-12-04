// "Resumo": everything still open across all lists, and everything completed grouped by day.
import { useState } from 'react';
import { CheckCircle2, CircleDashed } from 'lucide-react';
import { dayLabel, ymdOf } from '@talos/ui';
import { useData, byId, rows } from '../lib/store.ts';
import { addDaysYmd, lists, today, listIcon, type List, type Task } from '../lib/data.ts';
import { TaskRow } from '../components/TaskRow.tsx';
import { Empty, PageHead, Seg } from '../components/ui.tsx';
import { ui } from '../lib/ui-state.ts';

type Mode = 'open' | 'done';
type Period = '7' | '30' | 'all';

const isOpen = (t: Task) => t.status !== 'done' && t.status !== 'cancelled';
/** Shown as a row of its own: top-level, or a subtask whose parent is in a different state. */
const isRoot = (t: Task, same: (p: Task) => boolean) => {
  if (!t.parent_id) return true;
  const p = byId<Task>('tasks', t.parent_id);
  return !p || !same(p);
};
const openOrder = (d: string) => (a: Task, b: Task) => {
  const ka = a.due_date ? (a.due_date < d ? 0 : 1) : 2, kb = b.due_date ? (b.due_date < d ? 0 : 1) : 2;
  if (ka !== kb) return ka - kb;
  if (a.due_date !== b.due_date) return (a.due_date ?? '') < (b.due_date ?? '') ? -1 : 1;
  if (a.priority !== b.priority) return b.priority - a.priority;
  return (a.due_time ?? '99') < (b.due_time ?? '99') ? -1 : 1;
};

export function OverviewView() {
  const [mode, setModeState] = useState<Mode>(() => (localStorage.getItem('talos.overview') as Mode) || 'open');
  const setMode = (m: Mode) => { setModeState(m); localStorage.setItem('talos.overview', m); };
  return (
    <>
      <PageHead title="Resumo" sub={mode === 'open' ? 'Tudo que está em aberto, em todas as listas' : 'Tudo que você concluiu, dia a dia'}>
        <Seg value={mode} options={[['open', 'Em aberto'], ['done', 'Concluídas']]} onChange={setMode} />
      </PageHead>
      {mode === 'open' ? <OpenOverview /> : <DoneOverview />}
    </>
  );
}

function OpenOverview() {
  const d = today();
  const data = useData(() => {
    const open = rows<Task>('tasks').filter((t) => isOpen(t) && !t.is_habit);
    const week = addDaysYmd(d, 7);
    const kpi = {
      total: open.length,
      late: open.filter((t) => t.due_date && t.due_date < d).length,
      today: open.filter((t) => t.due_date === d).length,
      week: open.filter((t) => t.due_date && t.due_date > d && t.due_date <= week).length,
      undated: open.filter((t) => !t.due_date).length,
    };
    const roots = open.filter((t) => isRoot(t, isOpen));
    const groups = lists().map((l) => ({ l, items: roots.filter((t) => t.list_id === l.id).sort(openOrder(d)), count: open.filter((t) => t.list_id === l.id).length }))
      .filter((g) => g.items.length);
    return { kpi, groups };
  }, [d]);

  return (
    <div className="page">
      <div className="kpis" style={{ marginTop: 4 }}>
        <Kpi v={data.kpi.total} l="em aberto" />
        <Kpi v={data.kpi.late} l="atrasadas" hot={data.kpi.late > 0} />
        <Kpi v={data.kpi.today} l="para hoje" />
        <Kpi v={data.kpi.week} l="próximos 7 dias" />
        <Kpi v={data.kpi.undated} l="sem data" />
      </div>
      {data.groups.map(({ l, items, count }) => (
        <div key={l.id} className="section">
          <ListHead l={l} meta={`${count} ${count === 1 ? 'tarefa' : 'tarefas'}`} />
          {items.map((t) => <TaskRow key={t.id} task={t} />)}
        </div>
      ))}
      {!data.groups.length && <Empty icon={<CheckCircle2 />} title="Nada em aberto" hint="Tudo concluído por aqui." />}
    </div>
  );
}

function DoneOverview() {
  const [period, setPeriod] = useState<Period>('7');
  const d = today();
  const data = useData(() => {
    const done = rows<Task>('tasks').filter((t) => t.status === 'done' && t.completed_at);
    const dayOf = (t: Task) => ymdOf(new Date(t.completed_at!));
    const from = period === 'all' ? '' : addDaysYmd(d, -(Number(period) - 1));
    const inPeriod = done.filter((t) => dayOf(t) >= from);
    const kpi = {
      today: done.filter((t) => dayOf(t) === d).length,
      yesterday: done.filter((t) => dayOf(t) === addDaysYmd(d, -1)).length,
      week: done.filter((t) => dayOf(t) >= addDaysYmd(d, -6)).length,
      total: inPeriod.length,
    };
    const byDay = new Map<string, Task[]>();
    for (const t of inPeriod) { const k = dayOf(t); (byDay.get(k) ?? byDay.set(k, []).get(k)!).push(t); }
    const days = [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([day, items]) => {
      const perList = new Map<string, Task[]>();
      for (const t of items) { const k = t.list_id ?? ''; (perList.get(k) ?? perList.set(k, []).get(k)!).push(t); }
      const groups = [...perList.entries()].map(([id, ts]) => ({ id, l: byId<List>('lists', id), items: ts.sort((a, b) => (a.completed_at! < b.completed_at! ? 1 : -1)) }))
        .sort((a, b) => b.items.length - a.items.length);
      return { day, count: items.length, groups };
    });
    return { kpi, days };
  }, [d, period]);

  return (
    <div className="page">
      <div className="row" style={{ marginTop: 4, marginBottom: 10 }}>
        <div className="kpis grow">
          <Kpi v={data.kpi.today} l="hoje" />
          <Kpi v={data.kpi.yesterday} l="ontem" />
          <Kpi v={data.kpi.week} l="últimos 7 dias" />
          <Kpi v={data.kpi.total} l={period === 'all' ? 'no total' : `em ${period} dias`} />
        </div>
      </div>
      <Seg value={period} options={[['7', '7 dias'], ['30', '30 dias'], ['all', 'Tudo']]} onChange={setPeriod} />
      {data.days.map(({ day, count, groups }) => (
        <div key={day} className="section">
          <div className="section-head"><h3>{dayLabel(day)}</h3><span className="meta">{count} {count === 1 ? 'concluída' : 'concluídas'}</span></div>
          <div className="done-cards">
            {groups.map(({ id, l, items }) => (
              <div key={id || 'none'} className="tile done-card">
                <div className="ttl" style={{ cursor: l ? 'pointer' : undefined }} onClick={() => l && ui.go(l.system_key === 'inbox' ? { view: 'inbox' } : { view: 'list', id: l.id })}>
                  {listIcon(l) || <span className="dot" style={{ background: l?.color ?? 'var(--text-faint)' }} />}
                  <span className="grow">{l?.name ?? 'Sem lista'}</span><span className="faint" style={{ fontWeight: 500, fontSize: 12.5 }}>{items.length}</span>
                </div>
                {items.map((t) => {
                  const parent = t.parent_id ? byId<Task>('tasks', t.parent_id) : null;
                  return (
                    <div key={t.id} className="done-item" onClick={() => ui.select({ type: 'task', id: t.id })}>
                      <CheckCircle2 size={15} className="ok" />
                      <div className="grow"><div>{t.title}</div>{parent && <div className="faint" style={{ fontSize: 11.5 }}>↳ {parent.title}</div>}</div>
                      <span className="faint time">{new Date(t.completed_at!).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      ))}
      {!data.days.length && <Empty icon={<CircleDashed />} title="Nada concluído nesse período" />}
    </div>
  );
}

function ListHead({ l, meta }: { l: List; meta: string }) {
  return (
    <div className="section-head" style={{ cursor: 'pointer' }} onClick={() => ui.go(l.system_key === 'inbox' ? { view: 'inbox' } : { view: 'list', id: l.id })}>
      <h3 className="row" style={{ gap: 8 }}>{listIcon(l) || <span className="dot" style={{ background: l.color ?? 'var(--text-faint)' }} />}{l.name}</h3>
      <span className="meta">{meta}</span>
    </div>
  );
}

function Kpi({ v, l, hot }: { v: number; l: string; hot?: boolean }) {
  return <div className="kpi"><div className="v" style={hot ? { color: 'var(--accent)' } : undefined}>{v}</div><div className="l">{l}</div></div>;
}

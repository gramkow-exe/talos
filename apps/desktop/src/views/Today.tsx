import { useState } from 'react';
import { Sun, Video, MapPin, Flame, Sparkles, Mic } from 'lucide-react';
import { greeting, weekdayShort, ymdOf, fromYmd, dayLabel, timeOf } from '@talos/ui';
import { useData } from '../lib/store.ts';
import { addDaysYmd, dueOn, doneOn, eventsBetween, habits, habitStreak, overdue, today, toggleTask, calendarColor, habitLogs, type CalEvent } from '../lib/data.ts';
import { TaskRow } from '../components/TaskRow.tsx';
import { QuickAdd } from '../components/QuickAdd.tsx';
import { Checkbox, Empty } from '../components/ui.tsx';
import { native } from '../lib/native.ts';
import { ui } from '../lib/ui-state.ts';

export function TodayView() {
  const t = today();
  const [day, setDay] = useState(t);
  const isToday = day === t;
  const data = useData(() => {
    const start = fromYmd(day), end = fromYmd(addDaysYmd(day, 1));
    const strip = Array.from({ length: 14 }, (_, i) => addDaysYmd(t, i - 2)).map((d) => ({ d, n: dueOn(d).length + eventsBetween(fromYmd(d), fromYmd(addDaysYmd(d, 1))).length }));
    return { tasks: dueOn(day), late: isToday ? overdue() : [], events: eventsBetween(start, end), habits: habits(), done: doneOn(day), strip };
  }, [day]);
  const name = localStorage.getItem('talos.name');
  const important = data.tasks.filter((x) => x.priority >= 2).length;
  const summary = [
    data.events.length && `${data.events.length} ${data.events.length === 1 ? 'evento' : 'eventos'}`,
    data.tasks.length && `${data.tasks.length} ${data.tasks.length === 1 ? 'tarefa' : 'tarefas'}`,
    important && `${important} ${important === 1 ? 'importante' : 'importantes'}`,
    data.habits.length && `${data.habits.length} ${data.habits.length === 1 ? 'hábito' : 'hábitos'}`,
  ].filter(Boolean);

  return (
    <div className="page" style={{ padding: 0 }}>
      <div className="hero">
        <h1>{isToday ? `${greeting()}${name ? `, ${name}` : ''}` : dayLabel(day)}</h1>
        <div className="summary">
          {summary.length ? <>Você tem {summary.join(' · ')}{isToday ? ' hoje' : ''}.</> : <>Dia livre. Bom momento para planejar.</>}
          {data.late.length > 0 && <span className="chip danger">{data.late.length} atrasadas</span>}
        </div>
        <div className="datestrip">
          {data.strip.map(({ d, n }) => {
            const dt = fromYmd(d);
            return (
              <button key={d} className={`${d === day ? 'on' : ''} ${d === t ? 'today' : ''}`} onClick={() => setDay(d)}>
                <span style={{ fontSize: 11, textTransform: 'capitalize' }}>{weekdayShort(dt)}</span>
                <b>{dt.getDate()}</b>
                <span className="dots">{Array.from({ length: Math.min(n, 3) }, (_, i) => <i key={i} />)}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div style={{ padding: '0 36px 48px' }} className="grid2">
        <div>
          {data.late.length > 0 && (
            <div className="section">
              <div className="section-head"><h3 style={{ color: 'var(--danger)' }}>Atrasadas</h3><span className="meta">{data.late.length}</span>
                <button className="btn sm ghost right" onClick={() => data.late.forEach((x) => import('../lib/data.ts').then((m) => m.updateTask(x.id, { due_date: t })))}>Mover para hoje</button></div>
              {data.late.map((x) => <TaskRow key={x.id} task={x} showList />)}
            </div>
          )}
          <div className="section">
            <div className="section-head"><h3>{isToday ? 'Hoje' : dayLabel(day)}</h3><span className="meta">{ymdOf(fromYmd(day)).split('-').reverse().slice(0, 2).join('/')} · {data.tasks.length}</span></div>
            {data.tasks.map((x) => <TaskRow key={x.id} task={x} showList />)}
            <QuickAdd due={day} placeholder={isToday ? 'Adicionar para hoje — ex.: "Ligar contador 15h #fiscal"' : 'Adicionar tarefa'} />
            {!data.tasks.length && !data.late.length && <Empty icon={<Sun />} title="Nada pendente" hint="Use ⌥Espaço de qualquer lugar para capturar rápido." />}
          </div>
          {data.done.length > 0 && (
            <div className="section">
              <div className="section-head"><h3 className="muted">Concluídas</h3><span className="meta">{data.done.length}</span></div>
              {data.done.map((x) => <TaskRow key={x.id} task={x} />)}
            </div>
          )}
        </div>
        <div>
          <div className="section">
            <div className="section-head"><h3>Agenda</h3><span className="meta">{data.events.length}</span>
              <button className="btn sm ghost right" onClick={() => ui.go({ view: 'calendar' })}>Calendário</button></div>
            {data.events.length ? data.events.map((e) => <EventRow key={e.id + e.occ} e={e} />) : <div className="faint" style={{ padding: '10px 6px' }}>Sem eventos.</div>}
          </div>
          {data.habits.length > 0 && (
            <div className="section">
              <div className="section-head"><h3>Hábitos</h3><span className="meta">{data.habits.filter((h) => habitStreak(h.id).doneToday).length}/{data.habits.length}</span>
                <button className="btn sm ghost right" onClick={() => ui.go({ view: 'habits' })}>Ver todos</button></div>
              {data.habits.map((h) => <HabitLine key={h.id} id={h.id} />)}
            </div>
          )}
          <div className="section">
            <div className="mini-card">
              <div className="row" style={{ fontWeight: 700, marginBottom: 6 }}><Sparkles size={15} color="var(--accent)" /> Assistente</div>
              <div className="muted" style={{ fontSize: 12.5, marginBottom: 10 }}>Resumo da manhã, planejar o dia ou preparar uma reunião com os seus agentes.</div>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <button className="chip" onClick={() => { ui.toggleAI(true); window.dispatchEvent(new CustomEvent('ai:prompt', { detail: 'Planeje meu dia com base nas tarefas e eventos de hoje.' })); }}>Planejar o dia</button>
                <button className="chip" onClick={() => { ui.toggleAI(true); window.dispatchEvent(new CustomEvent('ai:prompt', { detail: 'Faça um resumo do que está atrasado e sugira prioridades.' })); }}>Resumo</button>
                <button className="chip" onClick={() => window.dispatchEvent(new Event('record:start'))}><Mic />Gravar áudio</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function EventRow({ e }: { e: CalEvent & { occ?: string } }) {
  const c = calendarColor(e.calendar_id);
  const now = Date.now();
  const live = new Date(e.start_at).getTime() - 10 * 60000 < now && new Date(e.end_at).getTime() > now;
  return (
    <div className="event-row" onClick={() => ui.select({ type: 'event', id: e.id, occ: e.occ })}>
      <span className="time">{e.all_day ? 'Dia todo' : timeOf(e.start_at)}</span>
      <span className="bar" style={{ background: c }} />
      <div className="grow">
        <div className="title ellipsis">{e.title}</div>
        <div className="faint" style={{ fontSize: 12 }}>{!e.all_day && `${timeOf(e.start_at)}–${timeOf(e.end_at)}`}{e.location ? <> · <MapPin size={11} style={{ verticalAlign: -1 }} /> {e.location}</> : null}</div>
      </div>
      {e.meeting_url && <button className={`btn sm ${live ? 'primary' : ''}`} onClick={(ev) => { ev.stopPropagation(); native.openUrl(e.meeting_url!); }}><Video />Entrar</button>}
    </div>
  );
}

export function HabitLine({ id }: { id: string }) {
  const d = useData(() => {
    const h = habits().find((x) => x.id === id)!;
    const logs = new Set(habitLogs(id));
    const week = Array.from({ length: 7 }, (_, i) => addDaysYmd(today(), i - 6)).map((x) => logs.has(x));
    return { h, s: habitStreak(id), week };
  }, [id]);
  if (!d.h) return null;
  return (
    <div className="habit">
      <Checkbox done={d.s.doneToday} onToggle={() => { if (!d.s.doneToday) { native.haptic(2); toggleTask(d.h); } }} square />
      <div className="grow" onClick={() => ui.select({ type: 'task', id })}>
        <div className="ellipsis" style={{ fontWeight: 500 }}>{d.h.title}</div>
        {d.s.streak > 0 && <span className="streak"><Flame size={12} />{d.s.streak} seguidos</span>}
      </div>
      <div className="habit-week">{d.week.map((on, i) => <i key={i} className={on ? 'on' : ''} />)}</div>
    </div>
  );
}

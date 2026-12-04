import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Video, MapPin, Trash2, X, Clock, Calendar as CalIcon, Repeat } from 'lucide-react';
import { fromYmd, monthName, weekdayShort, ymdOf, timeOf } from '@talos/ui';
import { rruleLabel } from '@talos/core';
import { byId, useData } from '../lib/store.ts';
import { addDaysYmd, calendarColor, calendars, createEvent, deleteEvent, eventsBetween, openTasks, today, updateEvent, extractMeetingUrl, type CalEvent, type Calendar } from '../lib/data.ts';
import { PageHead, Seg, Modal, EditableText } from '../components/ui.tsx';
import { ui } from '../lib/ui-state.ts';
import { native } from '../lib/native.ts';
import { toLocalInput } from '../components/TaskInspector.tsx';

type Mode = '1' | '2' | '3' | '4' | '7' | 'month';
const HOUR = 52;

export function CalendarView() {
  const [mode, setMode] = useState<Mode>((localStorage.getItem('talos.calmode') as Mode) ?? '7');
  const [anchor, setAnchor] = useState(today());
  const [draft, setDraft] = useState<{ start: Date; end: Date } | null>(null);
  const setM = (m: Mode) => { localStorage.setItem('talos.calmode', m); setMode(m); };
  const n = mode === 'month' ? 0 : Number(mode);
  const start = mode === '7' ? addDaysYmd(anchor, -((fromYmd(anchor).getDay() + 6) % 7)) : anchor;
  const step = (dir: number) => {
    if (mode === 'month') { const d = fromYmd(anchor); d.setMonth(d.getMonth() + dir, 1); setAnchor(ymdOf(d)); }
    else setAnchor(addDaysYmd(anchor, dir * n));
  };
  const a = fromYmd(anchor);
  return (
    <>
      <PageHead title={<>{monthName(a)} <span className="faint">{a.getFullYear()}</span></>} slim>
        <button className="btn sm" onClick={() => setAnchor(today())}>Hoje</button>
        <div className="row" style={{ gap: 0 }}><button className="icon-btn" onClick={() => step(-1)}><ChevronLeft /></button><button className="icon-btn" onClick={() => step(1)}><ChevronRight /></button></div>
        <Seg value={mode} onChange={setM} options={[['1', 'Dia'], ['2', '2'], ['3', '3'], ['4', '4'], ['7', 'Semana'], ['month', 'Mês']]} />
        <button className="btn sm primary" onClick={() => { const s = new Date(); s.setMinutes(0, 0, 0); s.setHours(s.getHours() + 1); setDraft({ start: s, end: new Date(s.getTime() + 3600000) }); }}>Novo evento</button>
      </PageHead>
      {mode === 'month' ? <MonthGrid anchor={anchor} onPick={(d) => { setAnchor(d); setM('1'); }} /> : <TimeGrid start={start} days={n} onCreate={(s, e) => setDraft({ start: s, end: e })} />}
      {draft && <EventDraft {...draft} onClose={() => setDraft(null)} />}
    </>
  );
}

function TimeGrid({ start, days, onCreate }: { start: string; days: number; onCreate: (s: Date, e: Date) => void }) {
  const body = useRef<HTMLDivElement>(null);
  const cols = Array.from({ length: days }, (_, i) => addDaysYmd(start, i));
  const data = useData(() => {
    const evs = eventsBetween(fromYmd(start), fromYmd(addDaysYmd(start, days)));
    const tasks = openTasks().filter((t) => t.due_date && t.due_time && cols.includes(t.due_date));
    return { evs, tasks };
  }, [start, days]);
  const [now, setNow] = useState(new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60000); return () => clearInterval(t); }, []);
  useEffect(() => { body.current?.scrollTo({ top: HOUR * 7.5 }); }, []);
  const t = today();
  const tpl = `56px repeat(${days}, 1fr)`;
  const allDay = data.evs.filter((e) => e.all_day);
  const drag = useRef<{ day: string; y0: number } | null>(null);
  const [sel, setSel] = useState<{ day: string; a: number; b: number } | null>(null);
  const yToMin = (y: number) => Math.max(0, Math.min(24 * 60, Math.round((y / HOUR) * 60 / 15) * 15));

  return (
    <div className="cal">
      <div className="cal-head" style={{ gridTemplateColumns: tpl }}>
        <div />
        {cols.map((d) => <div key={d} className={d === t ? 'today' : ''}><span style={{ textTransform: 'capitalize' }}>{weekdayShort(fromYmd(d))}</span><b>{fromYmd(d).getDate()}</b></div>)}
      </div>
      {allDay.length > 0 && (
        <div className="cal-allday" style={{ gridTemplateColumns: tpl }}>
          <div className="faint" style={{ fontSize: 10.5, padding: 6, textAlign: 'right' }}>dia todo</div>
          {cols.map((d) => <div key={d} style={{ padding: 2 }}>{allDay.filter((e) => ymdOf(new Date(e.start_at)) <= d && ymdOf(new Date(new Date(e.end_at).getTime() - 1)) >= d).map((e) =>
            <div key={e.id + e.occ} className="month-ev" style={{ fontSize: 11, padding: '2px 6px', borderRadius: 6, background: `color-mix(in srgb, ${calendarColor(e.calendar_id)} 18%, transparent)`, marginBottom: 2 }} onClick={() => ui.select({ type: 'event', id: e.id, occ: e.occ })}>{e.title}</div>)}</div>)}
        </div>
      )}
      <div className="cal-body" ref={body}>
        <div className="cal-grid" style={{ gridTemplateColumns: tpl, height: HOUR * 24 }}>
          <div className="cal-hours">{Array.from({ length: 24 }, (_, h) => <div key={h}>{h ? `${String(h).padStart(2, '0')}:00` : ''}</div>)}</div>
          {cols.map((d) => {
            const evs = layout(data.evs.filter((e) => !e.all_day && ymdOf(new Date(e.start_at)) === d));
            return (
              <div key={d} className={`cal-col ${d === t ? 'today' : ''}`}
                onMouseDown={(e) => { if (e.target !== e.currentTarget) return; const y = e.nativeEvent.offsetY; drag.current = { day: d, y0: y }; setSel({ day: d, a: yToMin(y), b: yToMin(y) + 30 }); }}
                onMouseMove={(e) => { if (drag.current?.day === d && e.target === e.currentTarget) { const m = yToMin(e.nativeEvent.offsetY); setSel({ day: d, a: Math.min(yToMin(drag.current.y0), m), b: Math.max(yToMin(drag.current.y0) + 15, m) }); } }}
                onMouseUp={() => { if (sel && drag.current) { const base = fromYmd(sel.day); onCreate(new Date(base.getTime() + sel.a * 60000), new Date(base.getTime() + Math.max(sel.b, sel.a + 15) * 60000)); } drag.current = null; setSel(null); }}>
                {sel?.day === d && <div className="cal-ev" style={{ top: sel.a / 60 * HOUR, height: (sel.b - sel.a) / 60 * HOUR, '--c': 'var(--accent)', pointerEvents: 'none' } as any}><b>Novo evento</b></div>}
                {evs.map(({ e, col, cols: nc }) => {
                  const s = new Date(e.start_at), en = new Date(e.end_at);
                  const top = (s.getHours() + s.getMinutes() / 60) * HOUR;
                  const h = Math.max(20, ((en.getTime() - s.getTime()) / 3600000) * HOUR - 2);
                  return (
                    <div key={e.id + e.occ} className="cal-ev" onClick={() => ui.select({ type: 'event', id: e.id, occ: e.occ })}
                      style={{ top, height: h, left: `calc(${(col / nc) * 100}% + 3px)`, width: `calc(${100 / nc}% - 6px)`, right: 'auto', '--c': calendarColor(e.calendar_id) } as any}>
                      <b className="ellipsis">{e.title}</b>{h > 34 && <span className="faint">{timeOf(e.start_at)}–{timeOf(e.end_at)}</span>}
                      {e.meeting_url && h > 50 && <div><Video size={11} /></div>}
                    </div>
                  );
                })}
                {data.tasks.filter((x) => x.due_date === d).map((x) => {
                  const [hh, mm] = x.due_time!.split(':').map(Number);
                  return <div key={x.id} className="cal-ev task" style={{ top: (hh + mm / 60) * HOUR, height: 24, '--c': 'var(--accent)' } as any} onClick={() => ui.select({ type: 'task', id: x.id })}>☐ {x.title}</div>;
                })}
                {d === t && <div className="cal-now" style={{ top: (now.getHours() + now.getMinutes() / 60) * HOUR }} />}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Side-by-side columns for overlapping events. */
function layout(evs: CalEvent[]) {
  const out: { e: CalEvent & { occ?: string }; col: number; cols: number }[] = [];
  let group: typeof out = []; let groupEnd = 0;
  const flush = () => { const n = Math.max(1, ...group.map((g) => g.col + 1)); group.forEach((g) => (g.cols = n)); out.push(...group); group = []; };
  for (const e of [...evs].sort((a, b) => (a.start_at < b.start_at ? -1 : 1))) {
    const s = Date.parse(e.start_at), en = Date.parse(e.end_at);
    if (group.length && s >= groupEnd) flush();
    const used = new Set(group.filter((g) => Date.parse(g.e.end_at) > s).map((g) => g.col));
    let col = 0; while (used.has(col)) col++;
    group.push({ e, col, cols: 1 });
    groupEnd = Math.max(groupEnd, en);
  }
  flush();
  return out;
}

function MonthGrid({ anchor, onPick }: { anchor: string; onPick: (d: string) => void }) {
  const a = fromYmd(anchor);
  const first = new Date(a.getFullYear(), a.getMonth(), 1);
  const start = ymdOf(new Date(first.getFullYear(), first.getMonth(), 1 - ((first.getDay() + 6) % 7)));
  const days = Array.from({ length: 42 }, (_, i) => addDaysYmd(start, i));
  const data = useData(() => ({ evs: eventsBetween(fromYmd(days[0]), fromYmd(addDaysYmd(days[41], 1))), tasks: openTasks().filter((t) => t.due_date && t.due_date >= days[0] && t.due_date <= days[41]) }), [anchor]);
  const t = today();
  return (
    <>
      <div className="cal-head" style={{ gridTemplateColumns: 'repeat(7, 1fr)', padding: 0 }}>{['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'].map((d) => <div key={d}>{d}</div>)}</div>
      <div className="month">
        {days.map((d) => {
          const evs = data.evs.filter((e) => ymdOf(new Date(e.start_at)) === d);
          const ts = data.tasks.filter((x) => x.due_date === d);
          return (
            <div key={d} className={`${fromYmd(d).getMonth() !== a.getMonth() ? 'out' : ''} ${d === t ? 'today' : ''}`} onDoubleClick={() => onPick(d)}>
              <span className="num">{fromYmd(d).getDate()}</span>
              {evs.slice(0, 3).map((e) => <div key={e.id + e.occ} className="ev" style={{ '--c': calendarColor(e.calendar_id) } as any} onClick={() => ui.select({ type: 'event', id: e.id, occ: e.occ })}>{!e.all_day && <span className="faint">{timeOf(e.start_at)} </span>}{e.title}</div>)}
              {ts.slice(0, 2).map((x) => <div key={x.id} className="ev" style={{ '--c': 'var(--accent)' } as any} onClick={() => ui.select({ type: 'task', id: x.id })}>☐ {x.title}</div>)}
              {evs.length + ts.length > 5 && <div className="faint" style={{ fontSize: 11 }}>+{evs.length + ts.length - 5}</div>}
            </div>
          );
        })}
      </div>
    </>
  );
}

function EventDraft({ start, end, onClose }: { start: Date; end: Date; onClose: () => void }) {
  const cals = calendars().filter((c) => c.enabled);
  const [f, setF] = useState({ title: '', start: toLocalInput(start.toISOString()), end: toLocalInput(end.toISOString()), location: '', meeting: '', calendar: cals.find((c) => c.is_default)?.id ?? cals[0]?.id ?? '', allDay: false, description: '' });
  const save = async () => {
    if (!f.title.trim()) return;
    await createEvent({ title: f.title, start: new Date(f.start), end: new Date(f.end), allDay: f.allDay, location: f.location || undefined, meetingUrl: f.meeting || undefined, calendarId: f.calendar || null, description: f.description });
    onClose();
  };
  return (
    <Modal title="Novo evento" onClose={onClose}>
      <input className="input" autoFocus placeholder="Título (ex.: Reunião com fornecedor)" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && save()} />
      <div className="row" style={{ marginTop: 10 }}>
        <input className="input" type="datetime-local" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} />
        <span className="faint">→</span>
        <input className="input" type="datetime-local" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} />
      </div>
      <label className="row" style={{ marginTop: 8, gap: 6 }}><input type="checkbox" checked={f.allDay} onChange={(e) => setF({ ...f, allDay: e.target.checked })} /> Dia todo</label>
      <label className="label">Local</label><input className="input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} />
      <label className="label">Link da reunião</label><input className="input" placeholder="https://meet.google.com/…" value={f.meeting} onChange={(e) => setF({ ...f, meeting: e.target.value })} />
      {cals.length > 0 && <><label className="label">Calendário</label>
        <select className="input" value={f.calendar} onChange={(e) => setF({ ...f, calendar: e.target.value })}>{cals.map((c) => <option key={c.id} value={c.id}>{c.name}{c.account ? ` · ${c.account}` : ''}</option>)}</select></>}
      <label className="label">Descrição</label><textarea className="input" rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
      <div className="modal-actions"><button className="btn" onClick={onClose}>Cancelar</button><button className="btn primary" onClick={save}>Criar</button></div>
    </Modal>
  );
}

export function EventInspector({ id, occ }: { id: string; occ?: string }) {
  const e = useData(() => byId<CalEvent>('events', id), [id]);
  const cal = useData(() => (e ? byId<Calendar>('calendars', e.calendar_id) : undefined), [e?.calendar_id]);
  if (!e) return <div className="inspector"><div className="empty">Evento não encontrado</div></div>;
  const s = new Date(occ ?? e.start_at);
  const en = new Date(s.getTime() + (Date.parse(e.end_at) - Date.parse(e.start_at)));
  const attendees: any[] = (() => { try { return JSON.parse(e.attendees); } catch { return []; } })();
  const set = (f: Partial<CalEvent>) => updateEvent(e.id, f);
  return (
    <div className="inspector">
      <div className="row" style={{ marginBottom: 10 }}>
        <span className="chip"><span className="dot" style={{ background: calendarColor(e.calendar_id) }} />{cal?.name ?? 'Calendário'}</span>
        <div className="grow" />
        <button className="icon-btn" onClick={() => { deleteEvent(e.id); ui.select(null); }}><Trash2 /></button>
        <button className="icon-btn" onClick={() => ui.select(null)}><X /></button>
      </div>
      <EditableText className="inspector-title" value={e.title} onCommit={(v) => set({ title: v })} multiline />
      <div className="muted" style={{ margin: '10px 0', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span className="row"><CalIcon size={14} />{s.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}</span>
        {!e.all_day && <span className="row"><Clock size={14} />{timeOf(s.toISOString())} – {timeOf(en.toISOString())}</span>}
        {e.rrule && <span className="row"><Repeat size={14} />{rruleLabel(e.rrule)}</span>}
        {e.location && <span className="row"><MapPin size={14} />{e.location}</span>}
      </div>
      {e.meeting_url && <button className="btn primary" style={{ width: '100%', justifyContent: 'center', height: 36 }} onClick={() => native.openUrl(e.meeting_url!)}><Video />Entrar na reunião</button>}
      {!e.rrule && <>
        <label className="label">Início</label><input className="input" type="datetime-local" value={toLocalInput(e.start_at)} onChange={(x) => { const ns = new Date(x.target.value); set({ start_at: ns.toISOString(), end_at: new Date(ns.getTime() + Date.parse(e.end_at) - Date.parse(e.start_at)).toISOString() }); }} />
        <label className="label">Fim</label><input className="input" type="datetime-local" value={toLocalInput(e.end_at)} onChange={(x) => set({ end_at: new Date(x.target.value).toISOString() })} />
      </>}
      <label className="label">Local</label><EditableText className="input" value={e.location ?? ''} onCommit={(v) => set({ location: v || null, meeting_url: e.meeting_url ?? extractMeetingUrl(v) })} />
      <label className="label">Descrição</label><EditableText className="input" value={e.description} onCommit={(v) => set({ description: v })} multiline />
      {attendees.length > 0 && <><label className="label">Participantes · {attendees.length}</label>
        {attendees.map((a, i) => <div key={i} className="row" style={{ padding: '3px 0' }}><span className="avatar" style={{ width: 24, height: 24, fontSize: 11 }}>{(a.name ?? a.email ?? '?')[0]?.toUpperCase()}</span><span className="ellipsis">{a.name ?? a.email}</span><span className="faint" style={{ marginLeft: 'auto', fontSize: 11 }}>{a.status ?? ''}</span></div>)}</>}
      <button className="btn sm" style={{ marginTop: 16 }} onClick={() => window.dispatchEvent(new CustomEvent('ai:prompt', { detail: `Prepare um briefing para a reunião "${e.title}" (${s.toLocaleString('pt-BR')}). Descrição: ${e.description}` }))}>✨ Preparar reunião com IA</button>
    </div>
  );
}

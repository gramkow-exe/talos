// Menu-bar popover: today's agenda and tasks at a glance, plus quick capture and recording.
import { Plus, Mic, AppWindow, Video } from 'lucide-react';
import { greeting, timeOf } from '@talos/ui';
import { useData } from '../lib/store.ts';
import { dueOn, eventsBetween, overdue, today, toggleTask, addDaysYmd, calendarColor } from '../lib/data.ts';
import { fromYmd } from '@talos/ui';
import { Checkbox } from '../components/ui.tsx';
import { native } from '../lib/native.ts';

export function TrayPopover() {
  const d = useData(() => {
    const t = today();
    return { tasks: [...overdue(), ...dueOn(t)].slice(0, 8), events: eventsBetween(new Date(), fromYmd(addDaysYmd(t, 1))).slice(0, 4) };
  }, []);
  return (
    <div className="tray">
      <div className="hd"><b>{greeting()}</b><div style={{ color: 'rgba(255,255,255,.5)', fontSize: 12, marginTop: 2 }}>{new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}</div></div>
      <div className="body">
        {d.events.map((e) => (
          <div key={e.id + e.occ} className="it">
            <span style={{ width: 3, alignSelf: 'stretch', borderRadius: 2, background: calendarColor(e.calendar_id) }} />
            <div style={{ flex: 1, minWidth: 0 }}><div className="ellipsis" style={{ fontWeight: 600 }}>{e.title}</div><div style={{ color: 'rgba(255,255,255,.5)', fontSize: 11.5 }}>{e.all_day ? 'Dia todo' : `${timeOf(e.start_at)}–${timeOf(e.end_at)}`}</div></div>
            {e.meeting_url && <button className="btn sm primary" onClick={() => native.openUrl(e.meeting_url!)}><Video size={13} />Entrar</button>}
          </div>
        ))}
        {d.events.length > 0 && <div style={{ height: 1, background: 'rgba(255,255,255,.08)', margin: '6px 8px' }} />}
        {d.tasks.map((t) => (
          <div key={t.id} className="it"><Checkbox done={false} priority={t.priority} onToggle={() => { native.haptic(2); toggleTask(t); }} /><span className="ellipsis" style={{ flex: 1 }}>{t.title}</span>
            {t.due_date && t.due_date < today() && <span style={{ color: '#FF6369', fontSize: 11 }}>atrasada</span>}</div>
        ))}
        {!d.tasks.length && !d.events.length && <div style={{ color: 'rgba(255,255,255,.45)', padding: 16, textAlign: 'center' }}>Tudo em dia ✨</div>}
      </div>
      <div className="ft">
        <button onClick={() => { native.hideWindow(); native.toggleLauncher(); }}><Plus />Capturar</button>
        <button onClick={() => { native.hideWindow(); native.openMain('record'); }}><Mic />Gravar</button>
        <button onClick={() => { native.hideWindow(); native.openMain('today'); }}><AppWindow />Abrir</button>
      </div>
    </div>
  );
}

// Generic form for node/integration fields (same FieldDef the daemon publishes in /meta).
import { useEffect, useState } from 'react';
import { get } from '../lib/api.ts';
import { rows } from '../lib/store.ts';
import type { FieldDef } from '../lib/automation.ts';

let integrationsCache: any[] | null = null;
export function Fields({ fields, value, onChange }: { fields: FieldDef[]; value: Record<string, any>; onChange: (v: Record<string, any>) => void }) {
  const [ints, setInts] = useState<any[]>(integrationsCache ?? []);
  const [skills, setSkills] = useState<any[]>([]);
  useEffect(() => {
    if (fields.some((f) => f.type === 'integration')) get<any[]>('/integrations').then((x) => { integrationsCache = x; setInts(x); }).catch(() => {});
    if (fields.some((f) => f.type === 'skill')) get<any[]>('/skills').then(setSkills).catch(() => setSkills(rows('skills')));
  }, [fields]);
  const set = (k: string, v: any) => onChange({ ...value, [k]: v });
  return (
    <>
      {fields.map((f) => {
        const v = value[f.key] ?? f.default ?? '';
        let input: React.ReactNode;
        switch (f.type) {
          case 'boolean': input = <label className="row" style={{ gap: 8 }}><button className={`switch ${v ? 'on' : ''}`} onClick={() => set(f.key, !v)} /><span className="muted" style={{ fontSize: 12.5 }}>{f.label}</span></label>; break;
          case 'select': input = <select className="input" value={v} onChange={(e) => set(f.key, e.target.value)}>{f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>; break;
          case 'number': input = <input className="input" type="number" value={v} placeholder={f.placeholder} onChange={(e) => set(f.key, e.target.value === '' ? undefined : Number(e.target.value))} />; break;
          case 'text': case 'code': case 'json': input = <textarea className="input" rows={f.type === 'text' ? 6 : 8} style={f.type !== 'text' ? { fontFamily: 'var(--mono)', fontSize: 12 } : undefined} value={typeof v === 'string' ? v : JSON.stringify(v, null, 2)} placeholder={f.placeholder} onChange={(e) => set(f.key, e.target.value)} />; break;
          case 'integration': input = <select className="input" value={v} onChange={(e) => set(f.key, e.target.value)}><option value="">Padrão</option>{ints.filter((i) => !f.integrationTypes?.length || f.integrationTypes.includes(i.type)).map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select>; break;
          case 'skill': input = <select className="input" value={v} onChange={(e) => set(f.key, e.target.value)}><option value="">Nenhuma</option>{skills.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>; break;
          case 'keyvalue': input = <textarea className="input" rows={3} style={{ fontFamily: 'var(--mono)', fontSize: 12 }} placeholder="chave: valor (uma por linha)" value={typeof v === 'object' ? Object.entries(v ?? {}).map(([a, b]) => `${a}: ${b}`).join('\n') : v} onChange={(e) => set(f.key, Object.fromEntries(e.target.value.split('\n').filter((l) => l.includes(':')).map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()])))} />; break;
          case 'list': input = <textarea className="input" rows={3} placeholder="um por linha" value={Array.isArray(v) ? v.join('\n') : v} onChange={(e) => set(f.key, e.target.value.split('\n').filter(Boolean))} />; break;
          default: input = <input className="input" type={f.secret ? 'password' : 'text'} value={v} placeholder={f.placeholder ?? (f.type === 'cron' ? '0 8 * * 1-5' : '')} onChange={(e) => set(f.key, e.target.value)} style={f.type === 'cron' || f.type === 'path' ? { fontFamily: 'var(--mono)' } : undefined} />;
        }
        return (
          <div key={f.key}>
            {f.type !== 'boolean' && <label className="label">{f.label}{f.required && <span style={{ color: 'var(--accent)' }}> *</span>}</label>}
            {f.type === 'boolean' && <div style={{ height: 10 }} />}
            {input}
            {f.help && <div className="faint" style={{ fontSize: 11.5, marginTop: 4 }}>{f.help}</div>}
          </div>
        );
      })}
    </>
  );
}

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { pillFor, priorityColor } from '@talos/ui';
import { useUI } from '../lib/ui-state.ts';

export function Checkbox({ done, priority = 0, onToggle, square }: { done: boolean; priority?: number; onToggle: () => void; square?: boolean }) {
  const c = done ? 'var(--success)' : priority > 0 ? priorityColor(priority) : undefined;
  return (
    <button className={`check ${done ? 'on' : ''} ${square ? 'square' : ''}`} style={c ? ({ '--c': c } as any) : undefined}
      onClick={(e) => { e.stopPropagation(); onToggle(); }} aria-label={done ? 'Reabrir' : 'Concluir'}>
      {done && <Check strokeWidth={3.5} />}
    </button>
  );
}

export function Pill({ name, color, children }: { name: string; color?: string | null; children?: ReactNode }) {
  const dark = document.documentElement.getAttribute('data-theme') === 'dark' || (!document.documentElement.getAttribute('data-theme') && matchMedia('(prefers-color-scheme: dark)').matches);
  const p = pillFor(name, color);
  const style = color?.startsWith('#') ? { color, background: `color-mix(in srgb, ${color} 15%, transparent)` } : { color: dark ? p.fgDark : p.fg, background: dark ? p.bgDark : p.bg };
  return <span className="pill" style={style}>{children ?? name}</span>;
}

export function Switch({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return <button className={`switch ${on ? 'on' : ''}`} onClick={() => onChange(!on)} role="switch" aria-checked={on} />;
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return <div className="seg">{options.map(([v, l]) => <button key={v} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>)}</div>;
}

export function Modal({ title, onClose, children, width }: { title?: string; onClose: () => void; children: ReactNode; width?: number }) {
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="modal" style={width ? { width } : undefined} onMouseDown={(e) => e.stopPropagation()}>
        {title && <h2>{title}</h2>}
        {children}
      </div>
    </div>
  );
}

export interface MenuEntry { label: string; icon?: ReactNode; onClick: () => void; danger?: boolean; sep?: boolean }
/** Context-menu style popover anchored at a point. */
export function Menu({ at, items, onClose }: { at: { x: number; y: number }; items: (MenuEntry | 'sep')[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos({ x: Math.min(at.x, innerWidth - r.width - 8), y: Math.min(at.y, innerHeight - r.height - 8) });
  }, [at]);
  useEffect(() => {
    const close = () => onClose();
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    setTimeout(() => window.addEventListener('mousedown', close), 0);
    window.addEventListener('keydown', k);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', k); };
  }, [onClose]);
  return (
    <div ref={ref} className="popover" style={{ left: pos.x, top: pos.y }} onMouseDown={(e) => e.stopPropagation()}>
      {items.map((it, i) => it === 'sep' ? <div key={i} className="menu-sep" /> : (
        <button key={i} className="menu-item" style={it.danger ? { color: 'var(--danger)' } : undefined} onClick={() => { it.onClick(); onClose(); }}>
          {it.icon}{it.label}
        </button>
      ))}
    </div>
  );
}
export function useMenu() {
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; items: (MenuEntry | 'sep')[] } | null>(null);
  return {
    open: (e: { clientX: number; clientY: number; preventDefault?: () => void }, items: (MenuEntry | 'sep')[]) => { e.preventDefault?.(); setMenu({ at: { x: e.clientX, y: e.clientY }, items }); },
    node: menu ? <Menu at={menu.at} items={menu.items} onClose={() => setMenu(null)} /> : null,
  };
}

export function Toast() {
  const t = useUI((s) => s.toast);
  return t ? <div className="toast">{t}</div> : null;
}

export function Empty({ icon, title, hint }: { icon?: ReactNode; title: string; hint?: string }) {
  return <div className="empty">{icon && <div style={{ fontSize: 28, marginBottom: 6 }}>{icon}</div>}<div style={{ fontWeight: 600, color: 'var(--text-muted)' }}>{title}</div>{hint && <div style={{ marginTop: 4 }}>{hint}</div>}</div>;
}

export function PageHead({ title, sub, children, slim }: { title: ReactNode; sub?: ReactNode; children?: ReactNode; slim?: boolean }) {
  return (
    <div className={`page-head ${slim ? 'slim' : ''}`}>
      <div className="grow"><h1 className="page-title">{title}</h1>{sub && <div className="page-sub">{sub}</div>}</div>
      {children && <div className="head-actions">{children}</div>}
    </div>
  );
}

/** Inline editable text that commits on blur/Enter. */
export function EditableText({ value, onCommit, className, placeholder, multiline }: { value: string; onCommit: (v: string) => void; className?: string; placeholder?: string; multiline?: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => { if (v !== value) onCommit(v); };
  if (multiline) return <textarea className={className} value={v} placeholder={placeholder} rows={Math.max(1, v.split('\n').length)} onChange={(e) => setV(e.target.value)} onBlur={commit} />;
  return <input className={className} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setV(value); (e.target as HTMLInputElement).blur(); } }} />;
}

export function useHotkey(key: string, fn: (e: KeyboardEvent) => void, deps: unknown[] = []) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const parts = key.toLowerCase().split('+');
      const k = parts.pop()!;
      const wantMeta = parts.includes('mod');
      if (e.key.toLowerCase() !== k) return;
      if (wantMeta !== (e.metaKey || e.ctrlKey)) return;
      if (parts.includes('shift') !== e.shiftKey) return;
      const tgt = e.target as HTMLElement;
      if (!wantMeta && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return;
      e.preventDefault(); fn(e);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

// ── ask(): in-app text prompt ────────────────────────────────────────────
// `window.prompt` returns null at once inside Tauri's WebView, so anything that asks for a name goes through here.
type AskReq = { title: string; value: string; ok: string; resolve: (v: string | null) => void };
let askReq: AskReq | null = null;
const askSubs = new Set<() => void>();
export function ask(title: string, value = '', ok = 'OK'): Promise<string | null> {
  askReq?.resolve(null);
  return new Promise((resolve) => { askReq = { title, value, ok, resolve }; askSubs.forEach((f) => f()); });
}
export function AskHost() {
  const [, tick] = useState(0);
  useEffect(() => { const f = () => tick((n) => n + 1); askSubs.add(f); return () => { askSubs.delete(f); }; }, []);
  const r = askReq;
  const [v, setV] = useState('');
  useEffect(() => { setV(r?.value ?? ''); }, [r]);
  if (!r) return null;
  const done = (val: string | null) => { askReq = null; r.resolve(val); askSubs.forEach((f) => f()); };
  return (
    <Modal title={r.title} width={380} onClose={() => done(null)}>
      <input className="input" autoFocus value={v} onChange={(e) => setV(e.target.value)} onFocus={(e) => e.target.select()}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) done(v); }} />
      <div className="modal-actions">
        <button className="btn" onClick={() => done(null)}>Cancelar</button>
        <button className="btn primary" onClick={() => done(v)}>{r.ok}</button>
      </div>
    </Modal>
  );
}

// App-wide UI state (route, selection, panels) in a tiny external store.
import { useSyncExternalStore } from 'react';

export type View =
  | 'today' | 'upcoming' | 'overview' | 'inbox' | 'list' | 'calendar' | 'habits' | 'notes' | 'tag' | 'search' | 'view'
  | 'dashboard' | 'chat' | 'agents' | 'agent' | 'flows' | 'flow' | 'prompts' | 'skills' | 'runs' | 'approvals' | 'integrations' | 'settings' | 'extensions' | 'ext' | 'recordings';
export interface Route { view: View; id?: string | null; q?: string }
interface State { route: Route; back: Route[]; selected: { type: 'task' | 'event'; id: string; occ?: string } | null; sidebar: boolean; ai: boolean; toast: string | null; recording: boolean; theme: 'system' | 'light' | 'dark' }

let state: State = {
  route: JSON.parse(localStorage.getItem('talos.route') ?? 'null') ?? { view: 'today' },
  back: [], selected: null, sidebar: localStorage.getItem('talos.sidebar') !== '0', ai: false, toast: null, recording: false,
  theme: (localStorage.getItem('talos.theme') as State['theme']) ?? 'system',
};
const subs = new Set<() => void>();
function set(p: Partial<State>) { state = { ...state, ...p }; subs.forEach((f) => f()); }
export function useUI<T>(sel: (s: State) => T): T {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => sel(state));
}
export const ui = {
  get: () => state,
  go(route: Route) {
    if (JSON.stringify(route) === JSON.stringify(state.route)) return;
    localStorage.setItem('talos.route', JSON.stringify(route));
    set({ route, back: [...state.back.slice(-30), state.route], selected: null });
  },
  back() { const b = state.back.at(-1); if (b) set({ route: b, back: state.back.slice(0, -1), selected: null }); },
  select(sel: State['selected']) { set({ selected: sel }); },
  toggleSidebar() { localStorage.setItem('talos.sidebar', state.sidebar ? '0' : '1'); set({ sidebar: !state.sidebar }); },
  toggleAI(v?: boolean) { set({ ai: v ?? !state.ai }); },
  setRecording(v: boolean) { set({ recording: v }); },
  setTheme(t: State['theme']) { localStorage.setItem('talos.theme', t); set({ theme: t }); applyTheme(); },
  toast(msg: string) { set({ toast: msg }); clearTimeout((ui as any)._t); (ui as any)._t = setTimeout(() => set({ toast: null }), 2600); },
};
/**
 * Opens a note scrolled to the line (block) of a task written in it, and flashes that line.
 * The editor picks the request up when it mounts (or right away if the note is already open).
 */
export function openTaskInNote(noteId: string, taskId: string) {
  (window as any).__talosRevealTask = taskId;
  ui.go({ view: 'notes', id: noteId });
  window.dispatchEvent(new CustomEvent('note:reveal'));
}

export function applyTheme() {
  const t = state.theme;
  if (t === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
}

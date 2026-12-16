import { useEffect } from 'react';
import { OverviewView } from './views/Overview.tsx';
import { useUI, ui, type View } from './lib/ui-state.ts';
import { useReplicaStatus, useData } from './lib/store.ts';
import { overdue, createNote, inbox, quickAdd } from './lib/data.ts';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { zoom } from './lib/zoom.ts';
import { native } from './lib/native.ts';
import { post } from './lib/api.ts';
import { Sidebar } from './components/Sidebar.tsx';
import { AskHost, Toast, ask, useHotkey } from './components/ui.tsx';
import { TaskInspector } from './components/TaskInspector.tsx';
import { Recorder } from './components/Recorder.tsx';
import { TodayView } from './views/Today.tsx';
import { UpcomingView, ListView, HabitsView, TagView } from './views/Tasks.tsx';
import { CalendarView, EventInspector } from './views/Calendar.tsx';
import { NotesView } from './views/Notes.tsx';
import { SearchView } from './views/Search.tsx';
import { DashboardView, AgentsView, AgentEditor, FlowsView, PromptsView, SkillsView, RunsView, ApprovalsView, IntegrationsView } from './views/Automation.tsx';
import { FlowEditor } from './views/FlowEditor.tsx';
import { ChatView, AIPanel } from './views/Chat.tsx';
import { SettingsView } from './views/Settings.tsx';
import { ExtensionsView, ExtensionView, ExtensionOff } from './views/Extensions.tsx';
import { RecordingsView } from './views/Recordings.tsx';
import { useExtensionsRuntime } from './lib/ext-runtime.ts';
import { useMod, type ModId } from './lib/modules.ts';
import { isMac, isTauri } from './lib/native.ts';

const AUTO_VIEWS = new Set(['dashboard', 'chat', 'agents', 'agent', 'flows', 'flow', 'prompts', 'skills', 'runs', 'approvals', 'integrations']);
/** Elements a press in the title-bar band must leave alone. */
const INTERACTIVE = 'button, a, input, textarea, select, [contenteditable="true"], .nav-item, .side-search, .spaces, .seg, .chip, .menu, .modal, .no-drag';
const TITLEBAR_H = 38;

const MENU_ROUTES: Record<string, View> = { 'go:today': 'today', 'go:upcoming': 'upcoming', 'go:overview': 'overview', 'go:inbox': 'inbox', 'go:calendar': 'calendar', 'go:notes': 'notes', 'go:agents': 'agents', 'go:chat': 'chat', 'go:settings': 'settings' };

async function newTask() {
  const title = await ask('Nova tarefa', '', 'Criar');
  if (title?.trim()) { const r = await quickAdd(title, { listId: ui.get().route.view === 'list' ? ui.get().route.id : inbox()?.id }); if (r.kind === 'task') ui.select({ type: 'task', id: r.id }); }
}
async function newNote() { const id = await createNote({ folderId: ui.get().route.view === 'notes' && ui.get().route.q && !['all', 'pinned', 'recent'].includes(ui.get().route.q!) ? ui.get().route.q : null }); ui.go({ view: 'notes', id }); }

/** Routes coming from the launcher/tray/deep links: "today", "note:<id>", "task:<id>", "ai:<text>", "link:talos://…". */
function handleRoute(r: string) {
  const [kind, ...rest] = r.split(':'); const arg = rest.join(':');
  if (kind === 'note') ui.go({ view: 'notes', id: arg });
  else if (kind === 'task') ui.select({ type: 'task', id: arg });
  else if (kind === 'list') ui.go({ view: 'list', id: arg });
  else if (kind === 'tag') ui.go({ view: 'tag', id: arg });
  else if (kind === 'ai') { ui.toggleAI(true); setTimeout(() => window.dispatchEvent(new CustomEvent('ai:prompt', { detail: arg })), 300); }
  else if (kind === 'chat' && arg) {
    // "ask …" in the launcher → a new conversation in the internal chat with the question already sent.
    post<{ id: string }>('/chats', { title: arg.slice(0, 60) }).then(async (c) => {
      ui.go({ view: 'chat', id: c.id });
      await post(`/chats/${c.id}/messages`, { text: arg });
    }).catch((e) => ui.toast(e.message));
  }
  else if (kind === 'folder') ui.go({ view: 'notes', q: arg });
  else if (kind === 'record') window.dispatchEvent(new CustomEvent('record:start', { detail: arg ? { folderId: arg } : {} }));
  else if (kind === 'link' && arg.startsWith('talos://draw-library')) {
    // Back from libraries.excalidraw.com: the drawing iframe (same origin) picks this up via the storage event.
    const lib = new URLSearchParams(arg.split('#')[1] ?? '').get('addLibrary');
    if (lib) { localStorage.setItem('talos.draw.pendingLibrary', lib); ui.toast('Biblioteca adicionada aos desenhos'); }
  }
  else if (kind === 'link') { /* talos://note/<id> etc. */ const m = arg.match(/talos:\/\/(note|task|list)\/([\w-]+)/); if (m) handleRoute(`${m[1]}:${m[2]}`); }
  else if (MENU_ROUTES[`go:${kind}`]) ui.go({ view: MENU_ROUTES[`go:${kind}`] });
}

export function App() {
  const route = useUI((s) => s.route);
  const selected = useUI((s) => s.selected);
  const sidebar = useUI((s) => s.sidebar);
  const ai = useUI((s) => s.ai);
  const { status, error } = useReplicaStatus();
  const badge = useData(() => overdue().length, []);
  const automation = useMod('automation');
  useExtensionsRuntime();

  // Custom title bar: the band above the cards (and the empty top of the page header) drags the window,
  // and a double click zooms/minimizes it like any Mac window. startDragging() swallows the mouse-up,
  // so the second click arrives as its own mousedown with detail === 2.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0 || e.clientY > TITLEBAR_H) return;
      const t = e.target as HTMLElement;
      if (t.closest(INTERACTIVE) || t.closest('.aside .card-main .page')) return;
      e.preventDefault();
      if (e.detail >= 2) native.titlebarDoubleClick();
      else native.startDragging();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  // Put the sidebar toggle right after the traffic lights, at their exact height (page zoom included).
  useEffect(() => {
    if (!isTauri || !isMac) return;
    const apply = async () => {
      const r = await native.trafficLights();
      if (!r) return;
      const z = zoom.get();
      const st = document.documentElement.style;
      st.setProperty('--tl-right', `${(r[3] ? r[1] : 0) / z}px`);
      st.setProperty('--tl-cy', `${(r[3] ? r[2] : 24) / z}px`);
    };
    const later = () => { void apply(); setTimeout(apply, 120); };
    later();
    window.addEventListener('resize', later);
    window.addEventListener('talos:zoom', later);
    return () => { window.removeEventListener('resize', later); window.removeEventListener('talos:zoom', later); };
  }, []);

  useEffect(() => { native.dockBadge(badge ? String(badge) : ''); }, [badge]);
  useEffect(() => {
    const offs = [
      native.listen<string>('menu', (id) => {
        if (MENU_ROUTES[id]) ui.go({ view: MENU_ROUTES[id] });
        else if (id === 'new:task') newTask();
        else if (id === 'new:note') newNote();
        else if (id === 'new:event') ui.go({ view: 'calendar' });
        else if (id === 'new:audio') window.dispatchEvent(new CustomEvent('record:start', { detail: {} }));
        else if (id === 'toggle:sidebar') ui.toggleSidebar();
        else if (id === 'zoom:in') zoom.step(1);
        else if (id === 'zoom:out') zoom.step(-1);
        else if (id === 'zoom:reset') zoom.set(1);
        else if (id === 'toggle:ai') ui.toggleAI();
      }),
      native.listen<string>('navigate', handleRoute),
    ];
    return () => { offs.forEach((p) => p.then((f) => f())); };
  }, []);
  useHotkey('Escape', () => { if (ui.get().selected) ui.select(null); }, []);
  useHotkey('mod+[', () => ui.back(), []);
  if (!('__TAURI_INTERNALS__' in window)) {
    // Browser dev: the native menu doesn't exist, so mirror its shortcuts.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useHotkey('mod+j', () => ui.toggleAI(), []);
  }

  const view = (() => {
    switch (route.view) {
      case 'today': return <TodayView />;
      case 'upcoming': return <UpcomingView />;
      case 'overview': return <OverviewView />;
      case 'inbox': return <ListView />;
      case 'list': return <ListView id={route.id} />;
      case 'calendar': return <CalendarView />;
      case 'habits': return <HabitsView />;
      case 'notes': return <NotesView id={route.id} folder={route.q ?? 'all'} />;
      case 'tag': return <TagView id={route.id!} />;
      case 'search': return <SearchView q={route.q} />;
      case 'dashboard': return <DashboardView />;
      case 'chat': return <ChatView id={route.id} />;
      case 'agents': return <AgentsView />;
      case 'agent': return <AgentEditor id={route.id!} />;
      case 'flows': return <FlowsView />;
      case 'flow': return <FlowEditor id={route.id!} />;
      case 'prompts': return <PromptsView />;
      case 'skills': return <SkillsView />;
      case 'runs': return <RunsView />;
      case 'approvals': return <ApprovalsView />;
      case 'integrations': return <IntegrationsView />;
      case 'settings': return <SettingsView />;
      case 'extensions': return <ExtensionsView />;
      case 'recordings': return <RecordingsView />;
      case 'ext': return <ExtensionView id={route.id as ModId} />;
      default: return <TodayView />;
    }
  })();

  const content = AUTO_VIEWS.has(route.view) && !automation.enabled ? <ExtensionOff id="automation" /> : view;
  const asideOpen = !!selected || ai;
  return (
    <div className={`shell ${sidebar ? '' : 'no-sidebar'}`}>
      {sidebar ? <Sidebar /> : null}
      <button className="icon-btn sidebar-toggle" title={`${sidebar ? 'Ocultar' : 'Mostrar'} barra lateral (⌘\\)`} onClick={() => ui.toggleSidebar()}>{sidebar ? <PanelLeftClose /> : <PanelLeftOpen />}</button>
      <main className="main">
        <div className="card-main">
          {status === 'error' ? <DaemonDown error={error} /> : status === 'loading' ? <div className="empty" style={{ marginTop: '30vh' }}>Carregando…</div> : content}
          <Recorder />
        </div>
      </main>
      <div className={`aside ${asideOpen ? 'open' : ''}`}>
        {selected ? <div className="card-main">{selected.type === 'task' ? <TaskInspector id={selected.id} /> : <EventInspector id={selected.id} occ={selected.occ} />}</div> : ai ? <AIPanel /> : null}
      </div>
      <Toast />
      <AskHost />
    </div>
  );
}

function DaemonDown({ error }: { error: string }) {
  return (
    <div className="empty" style={{ marginTop: '22vh' }}>
      <div style={{ fontSize: 36 }}>⚡︎</div>
      <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--text)', marginTop: 8 }}>Não consegui falar com o daemon do Talos</div>
      <div style={{ marginTop: 6 }}>{error}</div>
      <div style={{ marginTop: 14 }}><code>talos status</code> · <code>npm run setup</code></div>
      <button className="btn" style={{ marginTop: 16 }} onClick={() => location.reload()}>Tentar de novo</button>
    </div>
  );
}
void post;

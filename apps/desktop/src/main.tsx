import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App.tsx';
import { Launcher } from './views/Launcher.tsx';
import { TrayPopover } from './views/Tray.tsx';
import { connectEvents } from './lib/api.ts';
import { startReplica } from './lib/store.ts';
import { applyTheme } from './lib/ui-state.ts';
import { isTauri, isMac, native } from './lib/native.ts';

const hash = location.hash.replace(/^#\/?/, '');
const root = document.documentElement;
if (isTauri && isMac) root.classList.add('native');
if (hash !== 'launcher' && hash !== 'tray') import('./lib/zoom.ts').then((m) => m.zoom.restore());
if (hash === 'launcher' || hash === 'tray') root.classList.add('panel');
applyTheme();
// Follow the macOS accent colour when the user picked one (optional).
if (localStorage.getItem('talos.systemAccent') === '1') native.accent().then((c) => c && root.style.setProperty('--accent', c));

connectEvents();
startReplica();

createRoot(document.getElementById('root')!).render(
  <StrictMode>{hash === 'launcher' ? <Launcher /> : hash === 'tray' ? <TrayPopover /> : <App />}</StrictMode>,
);

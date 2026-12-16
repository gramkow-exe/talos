import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App.tsx';
import { Launcher } from './views/Launcher.tsx';
import { TrayPopover } from './views/Tray.tsx';
import { Island } from './views/ext/Island.tsx';
import { MiniPlayer, MusicWidget, MusicWallpaper } from './views/ext/MusicWindows.tsx';
import { connectEvents } from './lib/api.ts';
import { startReplica } from './lib/store.ts';
import { applyTheme } from './lib/ui-state.ts';
import { isTauri, isMac, native } from './lib/native.ts';

const hash = location.hash.replace(/^#\/?/, '');
const PANELS: Record<string, () => React.ReactElement> = {
  launcher: () => <Launcher />, tray: () => <TrayPopover />,
  island: () => <Island />, miniplayer: () => <MiniPlayer />, widget: () => <MusicWidget />, wallpaper: () => <MusicWallpaper />,
};
const root = document.documentElement;
if (isTauri && isMac) root.classList.add('native');
if (!PANELS[hash]) import('./lib/zoom.ts').then((m) => m.zoom.restore());
if (PANELS[hash]) root.classList.add('panel', `w-${hash}`);
applyTheme();
// Follow the macOS accent colour when the user picked one (optional).
if (localStorage.getItem('talos.systemAccent') === '1') native.accent().then((c) => c && root.style.setProperty('--accent', c));

connectEvents();
startReplica();

createRoot(document.getElementById('root')!).render(
  <StrictMode>{PANELS[hash] ? PANELS[hash]() : <App />}</StrictMode>,
);

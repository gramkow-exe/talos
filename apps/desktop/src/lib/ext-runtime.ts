// Runs in the main window: turns the extension settings into native state (windows, keyboard sounds,
// observers). The main window stays alive in the menu bar, so this keeps working with it closed.
import { useEffect, useRef, useState } from 'react';
import { native, isMac } from './native.ts';
import { mods, useMod } from './modules.ts';
import { useUI, ui } from './ui-state.ts';
import { useData } from './store.ts';
import { eventsBetween } from './data.ts';
import { useNowPlaying } from './music.ts';
import { savedWin } from '../views/ext/shared.tsx';
import { MINI } from '../views/ext/MusicWindows.tsx';

export function useExtensionsRuntime() {
  const island = useMod('island');
  const clack = useMod('clack');
  const music = useMod('music');
  const recording = useUI((s) => s.recording);

  // ── Ilha ──
  useEffect(() => { if (isMac) native.extWindow('island', island.enabled, { kind: 0, w: 300, h: 40 }); }, [island.enabled]);
  useEffect(() => { native.volumeObserve(island.enabled && island.volumeHud); }, [island.enabled, island.volumeHud]);
  const since = useRef(0);
  useEffect(() => {
    if (recording) since.current = Date.now();
    native.broadcast('talos:recording', { on: recording, since: since.current });
  }, [recording]);

  // ── Música ──
  useEffect(() => { native.musicObserve(music.enabled || (island.enabled && island.music) || (clack.enabled && clack.pauseMedia)); },
    [music.enabled, island.enabled, island.music, clack.enabled, clack.pauseMedia]);
  useEffect(() => {
    if (!isMac) return;
    const s = savedWin('miniplayer');
    const size = mods.get('music').miniSlim ? MINI.slim : MINI.full;
    native.extWindow('miniplayer', music.enabled && music.miniPlayer, { kind: music.miniFloat ? 3 : 4, x: s.x, y: s.y, ...size });
  }, [music.enabled, music.miniPlayer, music.miniFloat]);
  useEffect(() => {
    if (!isMac) return;
    const s = savedWin('widget');
    native.extWindow('widget', music.enabled && music.widget, { kind: 2, x: s.x, y: s.y, w: s.s ?? 220, h: s.s ?? 220 });
  }, [music.enabled, music.widget]);
  useEffect(() => { if (isMac) native.extWindow('wallpaper', music.enabled && music.wallpaper, { kind: 1, w: 800, h: 600 }); }, [music.enabled, music.wallpaper]);

  // ── Teclado ──
  const [minute, setMinute] = useState(0);
  useEffect(() => { const t = setInterval(() => setMinute((m) => m + 1), 30_000); return () => clearInterval(t); }, []);
  const inMeeting = useData(() => {
    if (!clack.enabled || !clack.pauseMeetings) return false;
    const now = new Date();
    return eventsBetween(new Date(now.getTime() - 12 * 3600e3), new Date(now.getTime() + 60e3))
      .some((e) => !e.all_day && new Date(e.start_at) <= now && new Date(e.end_at) > now);
  }, [minute, clack.enabled, clack.pauseMeetings]);
  const np = useNowPlaying(clack.enabled && clack.pauseMedia);
  const paused = (clack.pauseRecording && recording) || (clack.pauseMeetings && inMeeting) || (clack.pauseMedia && np.state === 'playing');
  useEffect(() => { native.clackConfigure({ ...clack, enabled: clack.enabled && isMac, paused }); }, [clack, paused]);
  useEffect(() => {
    const off = native.listen('clack:toggle', () => {
      const on = !mods.get('clack').enabled;
      mods.set('clack', { enabled: on });
      ui.toast(on ? 'Som do teclado ligado' : 'Som do teclado desligado');
    });
    return () => { off.then((f) => f()); };
  }, []);
}

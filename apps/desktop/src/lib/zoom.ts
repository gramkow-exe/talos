// Page zoom of the main window (Visualizar → Aumentar/Diminuir/Tamanho real, ⌘+ ⌘- ⌘0), remembered between launches.
// Uses the webview's native zoom, so layouts sized with vh keep fitting. In a plain browser the browser zooms itself.
import { isTauri } from './native.ts';

const KEY = 'talos.zoom';
const LEVELS = [0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

async function apply(level: number) {
  if (!isTauri) return;
  const { getCurrentWebview } = await import('@tauri-apps/api/webview');
  await getCurrentWebview().setZoom(level);
}

export const zoom = {
  get: () => Number(localStorage.getItem(KEY)) || 1,
  async set(level: number) { localStorage.setItem(KEY, String(level)); await apply(level); window.dispatchEvent(new Event('talos:zoom')); },
  step(dir: 1 | -1) {
    const cur = zoom.get();
    const next = dir > 0 ? LEVELS.find((l) => l > cur + 0.001) : [...LEVELS].reverse().find((l) => l < cur - 0.001);
    if (next) void zoom.set(next);
  },
  restore() { const z = zoom.get(); if (z !== 1) void apply(z); },
};

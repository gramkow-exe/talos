// Bits shared by the extension windows (island, mini player, widget, wallpaper).
import { useEffect, useState } from 'react';
import { native } from '../../lib/native.ts';

/** Hover as seen by the Mac (works while Talos is in the background, unlike CSS :hover in a non-key window). */
export function useNativeHover(label: string): boolean {
  const [h, setH] = useState(false);
  useEffect(() => {
    const off = native.listen<string>('native:hover', (p) => { const [l, v] = p.split(':'); if (l === label) setH(v === '1'); });
    return () => { off.then((f) => f()); };
  }, [label]);
  return h;
}

/** Equalizer bars for "playing". */
export function Bars({ playing, color }: { playing: boolean; color?: string }) {
  return <span className={`eq ${playing ? 'on' : ''}`} style={color ? { color } : undefined}><i /><i /><i /><i /></span>;
}

/** Drag the borderless window from anywhere that isn't a control. */
export function dragFrom(e: React.MouseEvent) {
  if (e.button !== 0) return;
  if ((e.target as HTMLElement).closest('button, input, a, .no-drag')) return;
  native.startDragging();
}

export const winKey = (label: string) => `talos.win.${label}`;
export function savedWin(label: string): { x?: number; y?: number; s?: number } {
  try { return JSON.parse(localStorage.getItem(winKey(label)) ?? '{}'); } catch { return {}; }
}
export function saveWin(label: string, patch: { x?: number; y?: number; s?: number }) {
  localStorage.setItem(winKey(label), JSON.stringify({ ...savedWin(label), ...patch }));
}

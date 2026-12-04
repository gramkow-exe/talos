// Light/dark themes from @talos/ui (Woday look: dark chrome behind white floating cards).
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Appearance, useColorScheme } from 'react-native';
import { dark, light, palette, radius, font, priorityColor, pillFor, type Theme } from '@talos/ui';
import { getState, setState } from './db';

export type AppearancePref = 'system' | 'light' | 'dark';
interface Ctx { t: Theme; scheme: 'light' | 'dark'; pref: AppearancePref; setPref: (p: AppearancePref) => void }
const ThemeCtx = createContext<Ctx>({ t: light, scheme: 'light', pref: 'system', setPref: () => {} });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [pref, setPrefState] = useState<AppearancePref>(() => (getState('appearance') as AppearancePref) || 'system');
  useEffect(() => { Appearance.setColorScheme(pref === 'system' ? 'unspecified' : pref); }, [pref]);
  const sys = useColorScheme();
  const scheme: 'light' | 'dark' = pref === 'system' ? (sys === 'dark' ? 'dark' : 'light') : pref;
  const value = useMemo<Ctx>(() => ({
    t: scheme === 'dark' ? dark : light, scheme, pref,
    setPref: (p) => { setState('appearance', p); setPrefState(p); },
  }), [scheme, pref]);
  return <ThemeCtx.Provider value={value}>{children}</ThemeCtx.Provider>;
}

export const useTheme = () => useContext(ThemeCtx);
export { palette, radius, font, priorityColor, pillFor };
export type { Theme };

/** Tag/list pill colours for the current scheme. */
export function pill(name: string, color: string | null | undefined, scheme: 'light' | 'dark') {
  const p = pillFor(name, color);
  return scheme === 'dark' ? { fg: p.fgDark, bg: p.bgDark } : { fg: p.fg, bg: p.bg };
}

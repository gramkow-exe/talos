// Talos design tokens — inspired by woday.today: dark chrome/sidebar, floating rounded content
// cards, quiet greys, one warm orange-red accent and soft coloured tag pills.
// Single source of truth for the desktop (CSS variables, see tokens.css) and the phone (React Native).

export const palette = {
  accent: '#F2542D',        // "Today", primary buttons, high priority
  accentSoft: '#FDE7E1',
  accentDark: '#FF6B45',
  blue: '#3B82F6', green: '#22A06B', purple: '#8B5CF6', yellow: '#F5A524', pink: '#EC4899', teal: '#14B8A6', grey: '#8E8E93',
};

export interface Theme {
  chrome: string;        // window background behind the cards (sidebar area)
  chromeText: string;
  chromeMuted: string;
  chromeHover: string;
  chromeActive: string;
  card: string;          // main content surface
  cardElevated: string;  // popovers, inspector
  surface: string;       // subtle fills inside cards (inputs, segmented controls)
  surfaceHover: string;
  border: string;
  divider: string;
  text: string;
  textMuted: string;
  textFaint: string;
  accent: string;
  accentSoft: string;
  accentText: string;
  danger: string;
  success: string;
  shadow: string;
}

export const light: Theme = {
  chrome: '#161616', chromeText: '#F2F2F2', chromeMuted: '#8C8C8C', chromeHover: 'rgba(255,255,255,0.06)', chromeActive: 'rgba(255,255,255,0.11)',
  card: '#FFFFFF', cardElevated: '#FFFFFF', surface: '#F3F3F3', surfaceHover: '#EBEBEB',
  border: '#DDDDDD', divider: '#EFEFEF',
  text: '#0A0A0A', textMuted: '#737373', textFaint: '#AAAAAA',
  accent: palette.accent, accentSoft: palette.accentSoft, accentText: '#FFFFFF',
  danger: '#E5484D', success: '#22A06B',
  shadow: '0 1px 2px rgba(0,0,0,0.06), 0 8px 24px rgba(0,0,0,0.08)',
};

export const dark: Theme = {
  chrome: '#0C0C0C', chromeText: '#EDEDED', chromeMuted: '#7A7A7A', chromeHover: 'rgba(255,255,255,0.05)', chromeActive: 'rgba(255,255,255,0.10)',
  card: '#1A1A1A', cardElevated: '#222222', surface: '#262626', surfaceHover: '#2E2E2E',
  border: '#333333', divider: '#262626',
  text: '#F2F2F2', textMuted: '#9A9A9A', textFaint: '#5E5E5E',
  accent: palette.accentDark, accentSoft: 'rgba(255,107,69,0.16)', accentText: '#FFFFFF',
  danger: '#FF6369', success: '#3DD68C',
  shadow: '0 1px 2px rgba(0,0,0,0.4), 0 8px 24px rgba(0,0,0,0.35)',
};

export const radius = { xs: 6, sm: 8, md: 10, lg: 14, card: 18, window: 20, pill: 999 };
export const space = { 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24, 8: 32, 10: 40 };

export const font = {
  family: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif',
  familyDisplay: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", system-ui, sans-serif',
  mono: '"SF Mono", ui-monospace, Menlo, monospace',
  size: { xs: 11, sm: 12, base: 13, md: 14, lg: 16, xl: 20, title: 30, hero: 34 },
  weight: { regular: '400', medium: '500', semibold: '600', bold: '700', heavy: '800' },
};

/** Priority: -2..3 → checkbox ring colour (Woday colours the circle by priority). */
export function priorityColor(p: number, t: Theme = light): string {
  if (p >= 3) return '#E5484D';
  if (p === 2) return t.accent;
  if (p === 1) return palette.yellow;
  if (p < 0) return palette.blue;
  return t.textFaint;
}

/** Soft pill colours for tags/lists, picked by name hash when no colour is set. */
export const pillColors = [
  { name: 'green', fg: '#1F7A4D', bg: '#DDF3E6', fgDark: '#5BD597', bgDark: 'rgba(61,214,140,0.14)' },
  { name: 'blue', fg: '#2459C9', bg: '#E1EAFE', fgDark: '#7EA8FF', bgDark: 'rgba(59,130,246,0.16)' },
  { name: 'purple', fg: '#6D3FD6', bg: '#ECE5FD', fgDark: '#B49BFF', bgDark: 'rgba(139,92,246,0.18)' },
  { name: 'yellow', fg: '#9A6200', bg: '#FDF1D6', fgDark: '#F7C05A', bgDark: 'rgba(245,165,36,0.16)' },
  { name: 'pink', fg: '#B42A6E', bg: '#FCE3EF', fgDark: '#F58BBE', bgDark: 'rgba(236,72,153,0.16)' },
  { name: 'teal', fg: '#0E7F74', bg: '#D9F4F0', fgDark: '#5ED8C8', bgDark: 'rgba(20,184,166,0.16)' },
  { name: 'red', fg: '#C2361B', bg: '#FDE5DF', fgDark: '#FF8A6E', bgDark: 'rgba(242,84,45,0.16)' },
];
export function pillFor(name: string, color?: string | null) {
  const byName = color ? pillColors.find((c) => c.name === color) : null;
  if (byName) return byName;
  let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return pillColors[h % pillColors.length];
}

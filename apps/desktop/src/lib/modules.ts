// Optional extensions ("Extensões"): each one can be switched on/off and has its own settings.
// Config lives in localStorage (shared by every Talos window, so the island/mini player see changes
// through the `storage` event) and the main window turns it into native state (windows, audio, observers).
import { useSyncExternalStore } from 'react';

export type ModId = 'automation' | 'island' | 'clack' | 'music';

export interface IslandCfg { enabled: boolean; music: boolean; events: boolean; recording: boolean; notifications: boolean; volumeHud: boolean; hover: boolean }
export interface ClackCfg {
  enabled: boolean; preset: string; volume: number; upSounds: boolean; randomPitch: boolean; spatial: boolean; modifiers: boolean;
  functionKeys: boolean; mouse: boolean; scroll: boolean; scrollHaptic: boolean; pauseRecording: boolean; pauseMeetings: boolean; pauseMedia: boolean;
}
export interface MusicCfg {
  enabled: boolean; miniPlayer: boolean; miniFloat: boolean; miniSlim: boolean; widget: boolean; wallpaper: boolean;
  backdrop: 'classic' | 'modern'; lyrics: boolean; hiResArt: boolean; controls: { lyrics: boolean; favorite: boolean; shuffle: boolean; copy: boolean };
}
export interface AutomationCfg { enabled: boolean }
interface Cfgs { automation: AutomationCfg; island: IslandCfg; clack: ClackCfg; music: MusicCfg }

export const DEFAULTS: Cfgs = {
  automation: { enabled: true },
  island: { enabled: false, music: true, events: true, recording: true, notifications: true, volumeHud: false, hover: true },
  clack: {
    enabled: false, preset: 'creme', volume: 0.6, upSounds: true, randomPitch: true, spatial: true, modifiers: true, functionKeys: true,
    mouse: false, scroll: false, scrollHaptic: true, pauseRecording: true, pauseMeetings: true, pauseMedia: false,
  },
  music: {
    enabled: false, miniPlayer: true, miniFloat: true, miniSlim: false, widget: false, wallpaper: false, backdrop: 'modern', lyrics: false, hiResArt: true,
    controls: { lyrics: true, favorite: true, shuffle: false, copy: false },
  },
};

export interface ModInfo { id: ModId; name: string; tagline: string; desc: string; icon: string; macOnly?: boolean; core?: boolean }
export const MODULES: ModInfo[] = [
  { id: 'island', name: 'Ilha', tagline: 'Atividades ao vivo no entalhe', icon: 'island', macOnly: true,
    desc: 'Uma ilha dinâmica em volta do entalhe da tela: música tocando, próxima reunião com contagem regressiva, gravação em andamento, avisos do Talos e HUD de volume. Passe o mouse para expandir; deslize com dois dedos para trocar de página.' },
  { id: 'clack', name: 'Teclado', tagline: 'Som de teclado mecânico em cada tecla', icon: 'keyboard', macOnly: true,
    desc: 'Som de switch mecânico em cada tecla, sintetizado no Mac sem latência: descida e subida da tecla, tom aleatório, áudio espacial pela posição da tecla, modificadores, cliques e rolagem com toque háptico. Pausa sozinho durante gravações e reuniões. ⌃⌥K liga e desliga.' },
  { id: 'music', name: 'Música', tagline: 'Tocando agora, sempre à vista', icon: 'music', macOnly: true,
    desc: 'Companheiro do Música, do Spotify e do YouTube Music (e do que estiver tocando no Mac): mini player flutuante (fino ou completo, esconde na borda da tela), widget na mesa e capa do álbum como papel de parede animado. Letras sincronizadas, favoritar, aleatório e gestos para pular faixas.' },
  { id: 'automation', name: 'Automação', tagline: 'Agentes, fluxos, prompts e execuções', icon: 'bot', core: true,
    desc: 'Painel, chat com IA, agentes, fluxos, prompts, skills, execuções, aprovações e integrações. Desligue se usa o Talos só para tarefas e notas.' },
];

const KEY = (id: ModId) => `talos.mod.${id}`;
const cache = new Map<ModId, unknown>();
const subs = new Set<() => void>();
const notify = () => { cache.clear(); subs.forEach((f) => f()); };
if (typeof window !== 'undefined') window.addEventListener('storage', (e) => { if (e.key?.startsWith('talos.mod.')) notify(); });

export const mods = {
  get<K extends ModId>(id: K): Cfgs[K] {
    if (cache.has(id)) return cache.get(id) as Cfgs[K];
    let v: Cfgs[K] = DEFAULTS[id];
    try { const raw = localStorage.getItem(KEY(id)); if (raw) v = { ...DEFAULTS[id], ...JSON.parse(raw) }; } catch { /* keep defaults */ }
    cache.set(id, v);
    return v;
  },
  set<K extends ModId>(id: K, patch: Partial<Cfgs[K]>) {
    localStorage.setItem(KEY(id), JSON.stringify({ ...mods.get(id), ...patch }));
    notify();
  },
  enabled: (id: ModId) => mods.get(id).enabled,
};

export function useMod<K extends ModId>(id: K): Cfgs[K] {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => mods.get(id));
}

export const CLACK_PRESETS: { id: string; name: string; hint: string }[] = [
  { id: 'creme', name: 'Creme', hint: 'Linear “clack” redondo' },
  { id: 'preto', name: 'MX Black', hint: 'Linear clássico, denso' },
  { id: 'vermelho', name: 'MX Red', hint: 'Linear leve, plástico ABS' },
  { id: 'marrom', name: 'MX Brown', hint: 'Tátil, grave em PBT' },
  { id: 'azul', name: 'MX Blue', hint: 'Clicky, estalo agudo' },
  { id: 'panda', name: 'Holy Panda', hint: 'Tátil forte, “thock”' },
  { id: 'topre', name: 'Topre', hint: 'Borracha, abafado' },
  { id: 'macbook', name: 'MacBook', hint: 'Teclas rasas de notebook' },
  { id: 'maquina', name: 'Máquina de escrever', hint: 'Golpe metálico' },
];

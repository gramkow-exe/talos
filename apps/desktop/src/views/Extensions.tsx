// Extensões: catalogue of optional features (switch each on/off) and one settings page per extension.
import { useEffect, useState } from 'react';
import { Keyboard, Music, Bot, Play, ShieldCheck, ShieldAlert, Settings2, ChevronRight, Sparkles } from 'lucide-react';
import { PageHead, Switch, Seg } from '../components/ui.tsx';
import { MODULES, CLACK_PRESETS, mods, useMod, type ModId } from '../lib/modules.ts';
import { native, isMac } from '../lib/native.ts';
import { ui } from '../lib/ui-state.ts';
import { useNowPlaying, fmtTime, sourceName } from '../lib/music.ts';

export function ModIcon({ id, size = 18 }: { id: ModId; size?: number }) {
  if (id === 'island') return <IslandGlyph size={size} />;
  if (id === 'clack') return <Keyboard size={size} />;
  if (id === 'music') return <Music size={size} />;
  return <Bot size={size} />;
}

/** A tiny pill-under-a-notch glyph (no lucide icon fits). */
export function IslandGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M8.5 4v1.5a2 2 0 0 0 2 2h3a2 2 0 0 0 2-2V4" fill="currentColor" />
    </svg>
  );
}

export function ExtensionsView() {
  return (
    <>
      <PageHead title="Extensões" sub="Funções extras que você liga quando quiser. Desligadas, não rodam nem aparecem na barra lateral." />
      <div className="page">
        <div className="ext-grid">
          {MODULES.map((m) => <ExtCard key={m.id} id={m.id} />)}
        </div>
      </div>
    </>
  );
}

function ExtCard({ id }: { id: ModId }) {
  const info = MODULES.find((m) => m.id === id)!;
  const cfg = useMod(id);
  const unavailable = info.macOnly && !isMac;
  return (
    <div className={`ext-card ${cfg.enabled ? 'on' : ''}`}>
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <div className={`ext-ic ${id}`}><ModIcon id={id} size={22} /></div>
        <div className="grow">
          <div className="ext-name">{info.name}{info.core && <span className="pill" style={{ marginLeft: 8, background: 'var(--surface)', color: 'var(--text-muted)' }}>Essencial</span>}</div>
          <div className="ext-tag">{info.tagline}</div>
        </div>
        <Switch on={cfg.enabled && !unavailable} onChange={(v) => { if (!unavailable) { mods.set(id, { enabled: v } as any); if (v && id !== 'automation') ui.go({ view: 'ext', id }); } }} />
      </div>
      <div className="ext-desc">{info.desc}</div>
      <div className="row" style={{ marginTop: 'auto' }}>
        {unavailable ? <span className="faint" style={{ fontSize: 12 }}>Disponível só no Mac</span>
          : id !== 'automation' && <button className="btn sm" onClick={() => ui.go({ view: 'ext', id })}><Settings2 />Configurar</button>}
      </div>
    </div>
  );
}

export function ExtensionView({ id }: { id: ModId }) {
  const info = MODULES.find((m) => m.id === id);
  const cfg = useMod(id);
  if (!info) return null;
  return (
    <>
      <PageHead title={<span className="row" style={{ gap: 12 }}><span className={`ext-ic ${id}`}><ModIcon id={id} size={20} /></span>{info.name}</span>} sub={info.tagline}>
        <span className="muted" style={{ fontSize: 13 }}>{cfg.enabled ? 'Ligada' : 'Desligada'}</span>
        <Switch on={cfg.enabled} onChange={(v) => mods.set(id, { enabled: v } as any)} />
      </PageHead>
      <div className="page" style={{ maxWidth: 820 }}>
        <p className="muted" style={{ marginTop: 0, lineHeight: 1.5 }}>{info.desc}</p>
        {id === 'island' && <IslandSettings />}
        {id === 'clack' && <ClackSettings />}
        {id === 'music' && <MusicSettings />}
      </div>
    </>
  );
}

function Row({ t, d, children }: { t: string; d?: React.ReactNode; children: React.ReactNode }) {
  return <div className="srow"><div className="grow"><div className="t">{t}</div>{d && <div className="d">{d}</div>}</div>{children}</div>;
}
function Toggle<K extends 'island' | 'clack' | 'music'>({ mod, k, t, d }: { mod: K; k: string; t: string; d?: string }) {
  const cfg = useMod(mod) as any;
  return <Row t={t} d={d}><Switch on={!!cfg[k]} onChange={(v) => mods.set(mod, { [k]: v } as any)} /></Row>;
}

// ── Ilha ──
function IslandSettings() {
  return (
    <>
      <h3>Mostrar na ilha</h3>
      <div className="settings-group">
        <Toggle mod="island" k="music" t="Música tocando" d="Capa e equalizador nas laterais; controles ao expandir" />
        <Toggle mod="island" k="events" t="Próxima reunião" d="Contagem regressiva nos 10 minutos antes, com botão Entrar" />
        <Toggle mod="island" k="recording" t="Gravação em andamento" d="Ponto vermelho e tempo enquanto grava um áudio" />
        <Toggle mod="island" k="notifications" t="Avisos do Talos" d="Lembretes e fluxos concluídos descem da ilha por alguns segundos" />
        <Toggle mod="island" k="volumeHud" t="HUD de volume" d="Mostra o nível do volume do sistema na ilha quando ele muda" />
      </div>
      <h3>Comportamento</h3>
      <div className="settings-group">
        <Toggle mod="island" k="hover" t="Expandir ao passar o mouse" d="Desligado, expande com um clique" />
        <Row t="Gestos" d="Deslize com dois dedos para os lados para trocar entre Agora e Hoje"><span className="faint">—</span></Row>
      </div>
    </>
  );
}

// ── Teclado ──
function ClackSettings() {
  const cfg = useMod('clack');
  const [trusted, setTrusted] = useState<boolean | null>(null);
  const [stats, setStats] = useState<{ today: number; total: number; week: number[] } | null>(null);
  useEffect(() => {
    const check = () => { native.axTrusted(false).then((t) => { setTrusted((prev) => { if (prev === false && t && mods.get('clack').enabled) mods.set('clack', {}); return t; }); }); native.clackStats().then(setStats); };
    check();
    const t = setInterval(check, 2000);
    return () => clearInterval(t);
  }, []);
  const max = Math.max(1, ...(stats?.week ?? [1]));
  const days = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
  return (
    <>
      {trusted === false && (
        <div className="ext-warn">
          <ShieldAlert size={18} />
          <div className="grow"><b>Falta a permissão de Monitoramento de Entrada.</b> O macOS só deixa um app ouvir o teclado dos outros apps com ela (Ajustes do Sistema → Privacidade e Segurança → Monitoramento de Entrada). O Talos não guarda o que você digita, só conta as teclas. Se o Talos já aparece marcado lá, desmarque e marque de novo: cada versão nova do app precisa ser autorizada outra vez.</div>
          <button className="btn sm primary" onClick={() => { native.axTrusted(true); native.openPrivacy('input'); }}>Permitir</button>
        </div>
      )}
      {trusted && <div className="ext-ok"><ShieldCheck size={16} />Permissão de Monitoramento de Entrada concedida</div>}

      <h3>Switch</h3>
      <div className="clack-grid">
        {CLACK_PRESETS.map((p) => (
          <div key={p.id} className={`clack-sw ${cfg.preset === p.id ? 'on' : ''}`} onClick={() => { mods.set('clack', { preset: p.id }); native.clackPreview(p.id); }}>
            <div className={`keycap k-${p.id}`} />
            <div className="grow"><div style={{ fontWeight: 600 }}>{p.name}</div><div className="faint" style={{ fontSize: 12 }}>{p.hint}</div></div>
            <button className="icon-btn" title="Ouvir" onClick={(e) => { e.stopPropagation(); native.clackPreview(p.id); }}><Play /></button>
          </div>
        ))}
      </div>

      <h3>Som</h3>
      <div className="settings-group">
        <Row t="Volume" d="Relativo ao volume do sistema"><input type="range" className="range" min={0} max={1} step={0.05} value={cfg.volume} onChange={(e) => mods.set('clack', { volume: Number(e.target.value) })} /></Row>
        <Toggle mod="clack" k="upSounds" t="Som ao soltar a tecla" d="Descida e subida, como um teclado de verdade" />
        <Toggle mod="clack" k="randomPitch" t="Tom aleatório" d="Pequenas variações para não soar repetitivo" />
        <Toggle mod="clack" k="spatial" t="Áudio espacial" d="Teclas da esquerda soam à esquerda, da direita à direita" />
        <Toggle mod="clack" k="modifiers" t="Teclas modificadoras" d="⌘ ⌥ ⌃ ⇧ também fazem som" />
        <Toggle mod="clack" k="functionKeys" t="Teclas de função" d="F1–F12, brilho, volume…" />
        <Toggle mod="clack" k="mouse" t="Cliques do mouse" />
        <Toggle mod="clack" k="scroll" t="Rolagem" d="Pequenos tiques ao rolar" />
        {cfg.scroll && <Toggle mod="clack" k="scrollHaptic" t="Toque háptico na rolagem" d="No trackpad Force Touch" />}
      </div>

      <h3>Silenciar automaticamente</h3>
      <div className="settings-group">
        <Toggle mod="clack" k="pauseRecording" t="Durante gravações de áudio" />
        <Toggle mod="clack" k="pauseMeetings" t="Durante eventos do calendário" d="Enquanto houver um evento acontecendo agora" />
        <Toggle mod="clack" k="pauseMedia" t="Enquanto toca música" d="Música ou Spotify tocando" />
        <Row t="Atalho global" d="Liga e desliga de qualquer app"><span><kbd>⌃</kbd> <kbd>⌥</kbd> <kbd>K</kbd></span></Row>
      </div>

      {stats && (
        <>
          <h3>Estatísticas</h3>
          <div className="settings-group" style={{ padding: 16 }}>
            <div className="row" style={{ alignItems: 'flex-end', gap: 28 }}>
              <div><div className="faint" style={{ fontSize: 12 }}>Hoje</div><div style={{ font: '800 28px var(--font-display)' }}>{stats.today.toLocaleString('pt-BR')}</div></div>
              <div><div className="faint" style={{ fontSize: 12 }}>Total</div><div style={{ font: '700 18px var(--font-display)' }}>{stats.total.toLocaleString('pt-BR')}</div></div>
              <div className="clack-week grow">
                {stats.week.map((n, i) => {
                  const d = new Date(); d.setDate(d.getDate() - (6 - i));
                  return <div key={i} title={`${n.toLocaleString('pt-BR')} teclas`}><i style={{ height: `${Math.max(3, (n / max) * 56)}px`, opacity: i === 6 ? 1 : 0.5 }} /><span>{days[d.getDay()]}</span></div>;
                })}
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
}

// ── Música ──
function MusicSettings() {
  const cfg = useMod('music');
  const np = useNowPlaying(cfg.enabled);
  const setCtl = (k: keyof typeof cfg.controls, v: boolean) => mods.set('music', { controls: { ...cfg.controls, [k]: v } });
  return (
    <>
      {cfg.enabled && (
        <div className="settings-group" style={{ padding: 12 }}>
          <div className="row" style={{ gap: 12 }}>
            {np.art ? <img src={np.art} style={{ width: 44, height: 44, borderRadius: 8, objectFit: 'cover' }} /> : <div className="ext-ic music"><Music size={20} /></div>}
            <div className="grow">
              {np.title ? <><div style={{ fontWeight: 600 }}>{np.title}</div><div className="muted" style={{ fontSize: 12 }}>{np.artist} · {sourceName(np)} · {fmtTime(np.duration)}</div>{np.hint && <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{np.hint}</div>}</>
                : <><div style={{ fontWeight: 600 }}>Nada tocando</div><div className="muted" style={{ fontSize: 12 }}>Toque algo no Música, no Spotify, no YouTube Music ou em qualquer aba do navegador. Na primeira vez o macOS pergunta se o Talos pode controlá-los.</div></>}
            </div>
          </div>
        </div>
      )}
      <h3>Mini player</h3>
      <div className="settings-group">
        <Toggle mod="music" k="miniPlayer" t="Mostrar mini player" d="Janela pequena com capa, controles e letra" />
        <Toggle mod="music" k="miniFloat" t="Flutuar sobre as janelas" />
        <Toggle mod="music" k="miniSlim" t="Formato fino" d="Uma barra só; clique duas vezes para abrir o completo" />
        <Row t="Gestos" d="Deslize com dois dedos para os lados sobre o player para pular faixas. Arraste até a borda da tela para escondê-lo; passe o mouse para trazer de volta."><span className="faint">—</span></Row>
      </div>
      <h3>Mesa</h3>
      <div className="settings-group">
        <Toggle mod="music" k="widget" t="Widget na mesa" d="Fica sobre o papel de parede. Pinça no trackpad para redimensionar" />
        <Toggle mod="music" k="wallpaper" t="Capa como papel de parede" d="Aparece enquanto há música no player e some quando você fecha o Música/Spotify" />
        {cfg.wallpaper && <Row t="Fundo" d="Clássico: a capa desfocada. Moderno: gradiente animado com as cores da capa"><Seg value={cfg.backdrop} onChange={(v) => mods.set('music', { backdrop: v })} options={[['classic', 'Clássico'], ['modern', 'Moderno']]} /></Row>}
      </div>
      <h3>Letras e botões</h3>
      <div className="settings-group">
        <Toggle mod="music" k="lyrics" t="Letras sincronizadas (online)" d="Busca a letra no LRCLIB (lrclib.net): envia só o nome da música, artista e álbum" />
        <Toggle mod="music" k="hiResArt" t="Capas em alta (online)" d="O navegador entrega a capa pequena; busca a mesma música no Deezer ou no iTunes (envia nome e artista) ou usa a miniatura do vídeo do YouTube" />
        <Row t="Botões extras no player" d="Escolha quais aparecem">
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {([['lyrics', 'Letra'], ['favorite', 'Favoritar'], ['shuffle', 'Aleatório'], ['copy', 'Copiar']] as const).map(([k, l]) => (
              <button key={k} className={`chip ${cfg.controls[k] ? 'on' : ''}`} onClick={() => setCtl(k, !cfg.controls[k])}>{l}</button>
            ))}
          </div>
        </Row>
      </div>
      <p className="faint" style={{ fontSize: 12, lineHeight: 1.5 }}><Sparkles size={12} style={{ verticalAlign: -2 }} /> Favoritar funciona no Música. Capas animadas, tela de bloqueio, Last.fm e Discord dependem de APIs privadas da Apple ou de contas externas e ficaram de fora por enquanto.</p>
    </>
  );
}

/** Shown when a route belongs to an extension that is switched off. */
export function ExtensionOff({ id }: { id: ModId }) {
  const info = MODULES.find((m) => m.id === id)!;
  return (
    <div className="empty" style={{ marginTop: '22vh' }}>
      <div className={`ext-ic ${id}`} style={{ margin: '0 auto 10px' }}><ModIcon id={id} size={22} /></div>
      <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--text)' }}>{info.name} está desligada</div>
      <div style={{ marginTop: 6 }}>{info.tagline}</div>
      <button className="btn primary" style={{ marginTop: 16 }} onClick={() => mods.set(id, { enabled: true } as any)}>Ligar {info.name}</button>
      <div style={{ marginTop: 10 }}><a onClick={() => ui.go({ view: 'extensions' })}>Ver todas as extensões <ChevronRight size={12} style={{ verticalAlign: -2 }} /></a></div>
    </div>
  );
}

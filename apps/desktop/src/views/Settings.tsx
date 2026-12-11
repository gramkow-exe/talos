import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Smartphone, Trash2, RefreshCw, Wifi, Shield, Calendar as CalIcon, Bell, Palette, Info, Mic, Copy } from 'lucide-react';
import { del, get, post, put } from '../lib/api.ts';
import { useFetch, useMeta, ago } from '../lib/automation.ts';
import { PageHead, Seg, Switch, Modal } from '../components/ui.tsx';
import { ui, useUI } from '../lib/ui-state.ts';
import { native, isTauri } from '../lib/native.ts';

export function SettingsView() {
  const theme = useUI((s) => s.theme);
  const meta = useMeta();
  const [name, setName] = useState(localStorage.getItem('talos.name') ?? '');
  return (
    <>
      <PageHead title="Ajustes" />
      <div className="page" style={{ maxWidth: 820 }}>
        <h3 className="row"><Palette size={16} />Geral</h3>
        <div className="settings-group">
          <div className="srow"><div className="grow"><div className="t">Aparência</div></div><Seg value={theme} onChange={(t) => ui.setTheme(t)} options={[['system', 'Sistema'], ['light', 'Claro'], ['dark', 'Escuro']]} /></div>
          <div className="srow"><div className="grow"><div className="t">Seu nome</div><div className="d">Usado na saudação do Hoje</div></div><input className="input" style={{ width: 200 }} value={name} onChange={(e) => { setName(e.target.value); localStorage.setItem('talos.name', e.target.value); }} /></div>
          {isTauri && <AutoStart />}
          <div className="srow"><div className="grow"><div className="t">Captura rápida</div><div className="d">Abre o launcher sobre qualquer app, inclusive em tela cheia</div></div><kbd>⌥</kbd><kbd>Espaço</kbd></div>
        </div>
        <Devices />
        <Remote />
        <Calendars />
        <Notifications />
        <h3 className="row"><Info size={16} />Sobre</h3>
        <div className="settings-group">
          <div className="srow"><div className="grow"><div className="t">Talos</div><div className="d">daemon {meta?.version ?? '…'} · dados em ~/Library/Application Support/Talos</div></div></div>
          <div className="srow"><div className="grow"><div className="t">Backups</div><div className="d">Diários automáticos (14 diários + 8 semanais). Manual: <code>talos backup</code> · restaurar: <code>talos restore &lt;pasta&gt;</code></div></div></div>
        </div>
      </div>
    </>
  );
}

function AutoStart() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => { import('@tauri-apps/plugin-autostart').then((m) => m.isEnabled()).then(setOn).catch(() => {}); }, []);
  if (on === null) return null;
  return <div className="srow"><div className="grow"><div className="t">Abrir ao iniciar sessão</div><div className="d">Fica na barra de menus</div></div>
    <Switch on={on} onChange={async (v) => { const m = await import('@tauri-apps/plugin-autostart'); v ? await m.enable() : await m.disable(); setOn(v); }} /></div>;
}

function Devices() {
  const { data, reload } = useFetch<any[]>('/v2/devices', ['devices.changed']);
  const [pair, setPair] = useState<{ code: string; link: string; urls: string[]; expiresAt: string; qr: string } | null>(null);
  const start = async () => {
    const r = await post('/v2/devices/pair');
    const qr = await QRCode.toDataURL(r.link, { margin: 1, width: 240 });
    setPair({ ...r, qr });
  };
  useEffect(() => { if (!pair) return; const t = setInterval(reload, 3000); return () => clearInterval(t); }, [pair]);
  return (
    <>
      <h3 className="row"><Smartphone size={16} />Aparelhos</h3>
      <div className="settings-group">
        {(data ?? []).map((d) => (
          <div key={d.id} className="srow">
            <span className="avatar">{d.platform === 'android' ? '🤖' : '📱'}</span>
            <div className="grow"><div className="t">{d.name}</div><div className="d">{d.revoked_at ? 'revogado' : d.last_seen_at ? `visto ${ago(d.last_seen_at)}` : 'nunca sincronizou'}</div></div>
            {!d.revoked_at && <button className="btn sm danger" onClick={async () => { if (await native.confirm(`Desconectar ${d.name}? Ele vai precisar parear de novo.`, 'Revogar')) { await del(`/v2/devices/${d.id}`); reload(); } }}><Trash2 />Revogar</button>}
          </div>
        ))}
        <div className="srow"><div className="grow"><div className="t">Conectar iPhone ou Android</div><div className="d">Abra o Talos no celular e escaneie o QR (vale 10 minutos)</div></div><button className="btn primary" onClick={start}>Parear aparelho</button></div>
      </div>
      {pair && (
        <Modal title="Parear aparelho" onClose={() => { setPair(null); reload(); }}>
          <div className="row" style={{ alignItems: 'flex-start', gap: 20 }}>
            <div className="qr"><img src={pair.qr} width={200} height={200} /></div>
            <div className="grow">
              <div className="muted">Código</div>
              <div className="code-big">{pair.code}</div>
              <div className="muted" style={{ marginTop: 10 }}>Endereços do Mac</div>
              {pair.urls.length ? pair.urls.map((u) => <div key={u} style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>{u}</div>) : <div className="faint" style={{ fontSize: 12 }}>Nenhum endereço alcançável. Instale o Tailscale ou ative a rede local.
                <button className="btn sm" style={{ marginTop: 6 }} onClick={async () => { await put('/v2/remote', { lan: true }); await start(); }}><Wifi />Ativar rede local</button></div>}
              <button className="btn sm" style={{ marginTop: 10 }} onClick={() => { navigator.clipboard.writeText(pair.link); ui.toast('Link copiado'); }}><Copy />Copiar link</button>
              <div className="faint" style={{ fontSize: 11.5, marginTop: 8 }}>Expira {new Date(pair.expiresAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</div>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

function Remote() {
  const { data, reload } = useFetch<any>('/v2/remote');
  if (!data) return null;
  const ts = data.tailscale ?? {};
  return (
    <>
      <h3 className="row"><Wifi size={16} />Acesso do celular</h3>
      <div className="settings-group">
        <div className="srow"><Shield size={18} className="muted" /><div className="grow"><div className="t">Tailscale {ts.running ? '· conectado' : ts.installed ? '· parado' : '· não instalado'}</div>
          <div className="d">{ts.running ? `${ts.dnsName ?? ''} ${ts.ips?.[0] ?? ''}` : 'Rede privada e grátis entre o Mac e o celular, funciona fora de casa.'}</div></div>
          {!ts.installed ? <button className="btn sm" onClick={() => native.openUrl('https://tailscale.com/download/mac')}>Baixar</button>
            : ts.running && !ts.serve ? <button className="btn sm" onClick={async () => { try { await post('/v2/remote/tailscale-serve'); reload(); } catch (e: any) { ui.toast(e.message); } }}>Ativar HTTPS</button> : null}</div>
        <div className="srow"><Wifi size={18} className="muted" /><div className="grow"><div className="t">Rede local (Wi-Fi de casa)</div><div className="d">Permite parear e sincronizar pela LAN, anunciado via Bonjour</div></div>
          <Switch on={!!data.lan} onChange={async (v) => { await put('/v2/remote', { lan: v }); reload(); }} /></div>
        <div className="srow"><div className="grow"><div className="t">Endereços</div><div className="d" style={{ fontFamily: 'var(--mono)' }}>{data.urls?.join('  ·  ') || '—'}</div></div><span className="faint">porta {data.port}</span></div>
      </div>
    </>
  );
}

function Calendars() {
  const { data, reload, error } = useFetch<any>('/v2/calendars/status', ['data.changed']);
  const [google, setGoogle] = useState<{ clientId: string; clientSecret: string } | null>(null);
  if (error || !data) return null;
  const apple = data.apple ?? {};
  return (
    <>
      <h3 className="row"><CalIcon size={16} />Calendários</h3>
      <div className="settings-group">
        <div className="srow"><span className="avatar"></span><div className="grow"><div className="t">Apple Calendar (iCloud)</div><div className="d">{apple.status === 'fullAccess' || apple.status === 'authorized' ? 'Conectado' : apple.helper ? `Acesso: ${apple.status}` : 'Helper não instalado (npm run setup)'}{apple.error ? ` · ${apple.error}` : ''}</div></div>
          {apple.status !== 'fullAccess' && apple.status !== 'authorized' && apple.helper && <button className="btn sm" onClick={async () => { await post('/v2/calendars/apple/request-access'); reload(); }}>Permitir acesso</button>}</div>
        <div className="srow"><span className="avatar">G</span><div className="grow"><div className="t">Google Calendar</div><div className="d">{data.google?.accounts?.length ? data.google.accounts.map((a: any) => a.account).join(', ') : data.google?.configured ? 'Pronto para conectar' : 'Configure seu OAuth client (Google Cloud › Credenciais › App para computador)'}</div></div>
          {data.google?.configured ? <button className="btn sm" onClick={async () => { const r = await post('/v2/calendars/google/connect'); if (r.url) native.openUrl(r.url); setTimeout(reload, 4000); }}>Conectar conta</button>
            : <button className="btn sm" onClick={() => setGoogle({ clientId: '', clientSecret: '' })}>Configurar</button>}</div>
        {(data.calendars ?? []).map((c: any) => (
          <div key={c.id} className="srow"><span className="dot" style={{ background: c.color ?? 'var(--accent)', width: 10, height: 10 }} /><div className="grow"><div className="t">{c.name}</div><div className="d">{c.source}{c.account ? ` · ${c.account}` : ''}{c.error ? ` · ⚠︎ ${c.error}` : ''}</div></div>
            <Switch on={!!c.enabled} onChange={async (v) => { await put(`/v2/calendars/${c.id}`, { enabled: v }); reload(); }} /></div>
        ))}
        <div className="srow"><div className="grow"><div className="d">{data.lastSyncAt ? `Última sincronização ${ago(data.lastSyncAt)}` : 'Ainda não sincronizou'}{data.lastError ? ` · ${data.lastError}` : ''}</div></div>
          <button className="btn sm" onClick={async () => { await post('/v2/calendars/sync'); reload(); }}><RefreshCw />Sincronizar</button></div>
      </div>
      {google && <Modal title="Google Calendar" onClose={() => setGoogle(null)}>
        <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.5 }}>No Google Cloud Console: crie um projeto, ative a Google Calendar API, configure a tela de consentimento (modo teste, seu e-mail como testador) e crie um ID do cliente OAuth do tipo <b>App para computador</b>. O segredo fica no Keychain do Mac.</div>
        <label className="label">Client ID</label><input className="input" value={google.clientId} onChange={(e) => setGoogle({ ...google, clientId: e.target.value })} />
        <label className="label">Client secret</label><input className="input" type="password" value={google.clientSecret} onChange={(e) => setGoogle({ ...google, clientSecret: e.target.value })} />
        <div className="modal-actions"><button className="btn" onClick={() => setGoogle(null)}>Cancelar</button>
          <button className="btn primary" onClick={async () => { await post('/v2/calendars/google/config', google); setGoogle(null); reload(); }}>Salvar</button></div>
      </Modal>}
    </>
  );
}

function Notifications() {
  const { data, reload } = useFetch<any>('/v2/settings');
  if (!data) return null;
  const n = data.ntfy ?? {};
  const set = async (p: any) => { await put('/v2/settings', p); reload(); };
  return (
    <>
      <h3 className="row"><Bell size={16} />Lembretes e notificações</h3>
      <div className="settings-group">
        <div className="srow"><div className="grow"><div className="t">Horário padrão</div><div className="d">Quando você escreve "amanhã" sem hora</div></div><input className="input" type="time" style={{ width: 110 }} value={data.defaultTime} onChange={(e) => set({ defaultTime: e.target.value })} /></div>
        <div className="srow"><div className="grow"><div className="t">Push pelo ntfy</div><div className="d">Tópico: <code>{n.topic}</code> · instale o app ntfy no celular e assine este tópico</div></div>
          <button className="btn sm" onClick={() => post('/v2/settings/test-ntfy').then(() => ui.toast('Enviado'))}>Testar</button><Switch on={!!n.enabled} onChange={(v) => set({ ntfy: { enabled: v } })} /></div>
        <div className="srow"><Mic size={18} className="muted" /><div className="grow"><div className="t">Transcrição de áudio</div><div className="d">{data.transcription?.model ? `whisper.cpp · ${data.transcription.model.split('/').pop()}` : data.transcription?.binary ? 'whisper instalado, falta o modelo (npm run setup baixa)' : 'whisper.cpp não instalado (brew install whisper-cpp)'}</div></div></div>
      </div>
    </>
  );
}
void get;

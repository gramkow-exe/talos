// Automação (tab): scheduled agents/flows with next run, enable/disable, "Executar agora", approvals,
// recent runs and integrations. Live data comes from the Mac; offline it falls back to the replica.
import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { Button, Card, Empty, Screen, SectionHeader, Toggle } from '@/components/ui';
import { api } from '@/lib/api';
import { Icon } from '@/components/Icon';
import { useQuery } from '@/lib/store';
import { all } from '@/lib/db';
import { respond, runNow, statusColor, statusLabel, useRemote, type Approval, type Field, type Run } from '@/lib/automation';
import { palette, useTheme } from '@/lib/theme';
import { dayLabel, timeOf } from '@talos/ui';
import { ymdLocal } from '@/lib/dates';


export interface Automation {
  id: string; kind: 'agent' | 'flow' | 'system'; name: string; description: string; icon: string | null; enabled: boolean;
  triggers: { type: string; label: string }[]; schedules: { cron: string; timezone: string | null; next: string[] }[];
  nextRun: string | null; lastRun: { id: string; status: string; at: string; error: string | null } | null;
  /** Built-in (kind 'system') automations: items waiting and items done. */
  pending?: number; processed?: number;
}
export interface IntegrationInfo { id: string; name: string; type: string; status: string; info: string | null }

/** "hoje 09:00", "amanhã 07:30", "sex, 5 dez 09:00". */
export const whenLabel = (iso: string) => `${dayLabel(ymdLocal(new Date(iso))).replace(/^(Hoje|Amanhã|Ontem)$/, (m) => m.toLowerCase())} ${timeOf(iso)}`;

export default function AutomationTab() {
  const { t } = useTheme();
  const local = useQuery(() => [
    ...all<any>(`SELECT id, name, description, icon, enabled, 'agent' AS kind FROM agents WHERE deleted_at IS NULL`),
    ...all<any>(`SELECT id, name, description, icon, enabled, 'flow' AS kind FROM flows WHERE deleted_at IS NULL`),
  ].sort((a, b) => a.name.localeCompare(b.name)));
  const autos = useRemote<Automation[]>('/v2/automations', []);
  const runs = useRemote<Run[]>('/v2/runs?limit=15', []);
  const approvals = useRemote<Approval[]>('/v2/approvals', []);
  const integrations = useRemote<IntegrationInfo[]>('/v2/integrations', []);
  const offline = !!autos.error;
  // Offline: show what the replica has (no schedule/next run info).
  const items: Automation[] = autos.data.length ? autos.data : local.map((x) => ({ ...x, enabled: !!x.enabled, triggers: [], schedules: [], nextRun: null, lastRun: null }));
  const system = items.filter((a) => a.kind === 'system');
  const scheduled = items.filter((a) => a.kind !== 'system' && a.schedules.length);
  const others = items.filter((a) => a.kind !== 'system' && !a.schedules.length);
  const decisions = approvals.data.filter((a) => a.kind !== 'result');
  const reload = () => { autos.reload(); runs.reload(); approvals.reload(); integrations.reload(); };

  return (
    <Screen title="Automação" subtitle={offline ? 'Mac indisponível' : 'agentes e fluxos do Mac'}>
      {offline && (
        <View style={[styles.banner, { backgroundColor: t.card }]}>
          <Icon name="cloudOff" size={16} color={t.textMuted} />
          <Text style={{ color: t.textMuted, flex: 1, fontSize: 14 }}>Sem conexão com o Mac. Agendamentos, execuções e ajustes precisam do Mac ligado e alcançável.</Text>
        </View>
      )}

      {decisions.length > 0 && (
        <Card>
          <SectionHeader title="Aguardando você" count={decisions.length} accent />
          {decisions.map((a) => <ApprovalCard key={a.id} a={a} onDone={reload} />)}
        </Card>
      )}

      {system.length > 0 && (
        <Card>
          <SectionHeader title="Automáticas" count={system.length} />
          {system.map((a, i) => <AutomationRow key={a.id} a={a} last={i === system.length - 1} onChanged={reload} disabled={offline} />)}
        </Card>
      )}

      {scheduled.length > 0 && (
        <Card>
          <SectionHeader title="Agendados" count={scheduled.length} />
          {scheduled.map((a, i) => <AutomationRow key={a.id} a={a} last={i === scheduled.length - 1} onChanged={reload} disabled={offline} />)}
        </Card>
      )}

      <Card>
        <SectionHeader title={scheduled.length ? 'Outros agentes e fluxos' : 'Agentes e fluxos'} count={others.length} />
        {items.length === 0 ? <Empty icon="bolt" title="Nada por aqui" text="Crie agentes e fluxos no Mac." /> : null}
        {others.map((a, i) => <AutomationRow key={a.id} a={a} last={i === others.length - 1} onChanged={reload} disabled={offline} />)}
      </Card>

      <Card>
        <SectionHeader title="Execuções recentes" count={runs.data.length || undefined} />
        {runs.data.length === 0 && !offline ? <Empty icon="clock" title="Nenhuma execução ainda" /> : null}
        {runs.data.map((r, i) => <RunRow key={r.id} r={r} last={i === runs.data.length - 1} />)}
      </Card>

      {integrations.data.length > 0 && (
        <Card>
          <SectionHeader title="Integrações" count={integrations.data.length} />
          {integrations.data.map((it, i) => <IntegrationRow key={it.id} it={it} last={i === integrations.data.length - 1} onTested={integrations.reload} />)}
        </Card>
      )}
    </Screen>
  );
}

export function AutomationRow({ a, last, onChanged, disabled }: { a: Automation; last?: boolean; onChanged: () => void; disabled?: boolean }) {
  const { t } = useTheme();
  const [enabled, setEnabled] = useState(a.enabled);
  const [running, setRunning] = useState(false);
  useEffect(() => setEnabled(a.enabled), [a.enabled]);
  const toggle = async (v: boolean) => {
    setEnabled(v); Haptics.selectionAsync().catch(() => {});
    try { await api(`/v2/automations/${encodeURIComponent(a.id)}`, { method: 'PUT', body: { enabled: v } }); onChanged(); }
    catch (e: any) { setEnabled(!v); Alert.alert('Não foi possível alterar', e?.message ?? String(e)); }
  };
  const run = async () => {
    setRunning(true);
    try {
      const r: any = await runNow(a.id); Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {}); onChanged();
      if (r?.id) router.push(`/run/${r.id}`);
      else if (a.kind === 'system') Alert.alert(a.name, r?.queued ? `${r.queued} áudio${r.queued > 1 ? 's' : ''} na fila do Mac.` : 'Nenhum áudio pendente.');
    }
    catch (e: any) { Alert.alert(`Não foi possível executar “${a.name}”`, e?.message ?? String(e)); }
    finally { setRunning(false); }
  };
  const color = a.kind === 'agent' ? palette.purple : a.kind === 'system' ? t.accent : palette.teal;
  const sub = a.kind === 'system' ? [
    'Ao gravar áudio',
    !enabled ? 'pausado' : a.pending ? `${a.pending} na fila` : 'em dia',
  ].join(' · ') : [
    a.kind === 'agent' ? 'Agente' : 'Fluxo',
    a.nextRun ? `próxima ${whenLabel(a.nextRun)}` : a.schedules.length && !enabled ? 'pausado' : a.triggers.map((x) => x.label).join(', ') || null,
  ].filter(Boolean).join(' · ');
  return (
    <Pressable onPress={() => router.push(`/automation/${a.id}`)} style={({ pressed }) => [styles.item, { backgroundColor: pressed ? t.surface : t.card }, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.divider }]}>
      <View style={[styles.itemIcon, { backgroundColor: color + '1F' }]}>
        {a.icon && !/^[a-z.-]+$/.test(a.icon) ? <Text style={{ fontSize: 16 }}>{a.icon}</Text> : <Icon name={a.kind === 'agent' ? 'sparkles' : a.kind === 'system' ? 'waveform' : 'flow'} size={16} color={color} />}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: enabled ? t.text : t.textMuted, fontSize: 16, fontWeight: '600' }} numberOfLines={1}>{a.name}</Text>
        <Text style={{ color: t.textMuted, fontSize: 12.5 }} numberOfLines={1}>{sub}</Text>
        {a.lastRun ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
            <View style={[styles.statusDot, { backgroundColor: statusColor(a.lastRun.status, t) }]} />
            <Text style={{ color: t.textFaint, fontSize: 12 }} numberOfLines={1}>{statusLabel[a.lastRun.status] ?? a.lastRun.status} · {whenLabel(a.lastRun.at)}</Text>
          </View>
        ) : null}
      </View>
      <Pressable onPress={run} disabled={running || disabled} hitSlop={6} style={({ pressed }) => [styles.runBtn, { backgroundColor: t.accentSoft, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 }]}>
        {running ? <ActivityIndicator size="small" color={t.accent} /> : <Icon name="play" size={12} color={t.accent} />}
      </Pressable>
      <Toggle value={enabled} onValueChange={toggle} disabled={disabled} />
    </Pressable>
  );
}

export function RunRow({ r, last }: { r: Run; last?: boolean }) {
  const { t } = useTheme();
  return (
    <Pressable onPress={() => router.push(`/run/${r.id}`)} style={({ pressed }) => [styles.run, { backgroundColor: pressed ? t.surface : t.card }, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.divider }]}>
      <View style={[styles.statusDot, { backgroundColor: statusColor(r.status, t) }]} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: t.text, fontSize: 15, fontWeight: '500' }} numberOfLines={1}>{r.flowName}</Text>
        <Text style={{ color: t.textMuted, fontSize: 12 }}>{statusLabel[r.status] ?? r.status} · {whenLabel(r.createdAt)}</Text>
      </View>
      <Icon name="chevronRight" size={12} color={t.textFaint} />
    </Pressable>
  );
}

function IntegrationRow({ it, last, onTested }: { it: IntegrationInfo; last?: boolean; onTested: () => void }) {
  const { t } = useTheme();
  const [busy, setBusy] = useState(false);
  const ok = it.status === 'ok';
  const test = async () => {
    setBusy(true);
    try { const r = await api<any>(`/v2/integrations/${encodeURIComponent(it.id)}/test`, { body: {}, timeoutMs: 30000 }); Haptics.notificationAsync(r.status === 'ok' ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Warning).catch(() => {}); onTested(); }
    catch (e: any) { Alert.alert('Falha no teste', e?.message ?? String(e)); }
    finally { setBusy(false); }
  };
  return (
    <View style={[styles.item, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.divider }]}>
      <View style={[styles.statusDot, { backgroundColor: ok ? t.success : it.status === 'unknown' ? t.textFaint : t.danger, width: 10, height: 10 }]} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: t.text, fontSize: 15, fontWeight: '600' }}>{it.name}</Text>
        {it.info ? <Text style={{ color: t.textMuted, fontSize: 12 }} numberOfLines={2}>{it.info}</Text> : null}
      </View>
      <Pressable onPress={test} disabled={busy} style={({ pressed }) => [styles.testBtn, { backgroundColor: t.surface, opacity: pressed ? 0.7 : 1 }]}>
        {busy ? <ActivityIndicator size="small" color={t.textMuted} /> : <Text style={{ color: t.text, fontWeight: '600', fontSize: 13 }}>Testar</Text>}
      </Pressable>
    </View>
  );
}

export function ApprovalCard({ a, onDone }: { a: Approval; onDone: () => void }) {
  const { t } = useTheme();
  const [values, setValues] = useState<Record<string, any>>(() => Object.fromEntries((a.fields ?? []).map((f) => [f.key, f.default ?? (f.type === 'boolean' ? false : '')])));
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async (body: Parameters<typeof respond>[1]) => {
    setBusy(true);
    try { await respond(a.id, body); Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {}); onDone(); }
    catch (e: any) { Alert.alert('Não foi possível responder', e?.message ?? String(e)); }
    finally { setBusy(false); }
  };
  return (
    <View style={[styles.approval, { borderTopColor: t.divider }]}>
      <Text style={{ color: t.text, fontSize: 16, fontWeight: '700' }}>{a.title}</Text>
      {a.message ? <Text style={{ color: t.textMuted, fontSize: 14, lineHeight: 20 }} numberOfLines={8}>{a.message}</Text> : null}
      {(a.fields ?? []).map((f) => <FieldInput key={f.key} f={f} value={values[f.key]} onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))} />)}
      {a.kind === 'approval' && <TextInput value={comment} onChangeText={setComment} placeholder="Comentário (opcional)" placeholderTextColor={t.textFaint} style={[styles.input, { backgroundColor: t.surface, color: t.text }]} />}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {a.kind === 'approval' ? <>
          <Button kind="danger" label="Rejeitar" onPress={() => send({ approved: false, comment })} disabled={busy} style={{ flex: 1, height: 42 }} />
          <Button label="Aprovar" icon="check" onPress={() => send({ approved: true, comment, values })} loading={busy} style={{ flex: 1, height: 42 }} />
        </> : a.kind === 'form' ? <>
          <Button kind="secondary" label="Dispensar" onPress={() => send({ dismiss: true })} disabled={busy} style={{ flex: 1, height: 42 }} />
          <Button label="Enviar" onPress={() => send({ values })} loading={busy} style={{ flex: 1, height: 42 }} />
        </> : <Button kind="secondary" label="Ok" onPress={() => send({ dismiss: true })} loading={busy} style={{ flex: 1, height: 42 }} />}
      </View>
    </View>
  );
}

function FieldInput({ f, value, onChange }: { f: Field; value: any; onChange: (v: any) => void }) {
  const { t } = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: t.textMuted, fontSize: 13, fontWeight: '600' }}>{f.label}{f.required ? ' *' : ''}</Text>
      {f.type === 'boolean' ? <Toggle value={!!value} onValueChange={onChange} style={{ alignSelf: 'flex-start' }} />
        : f.type === 'select' && f.options ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {f.options.map((o) => <Pressable key={o.value} onPress={() => onChange(o.value)} style={[styles.opt, { backgroundColor: value === o.value ? t.accent : t.surface }]}><Text style={{ color: value === o.value ? '#fff' : t.text, fontWeight: '600' }}>{o.label}</Text></Pressable>)}
          </View>
        ) : <TextInput value={value == null ? '' : String(value)} onChangeText={(v) => onChange(f.type === 'number' ? (v === '' ? '' : Number(v)) : v)} placeholder={f.placeholder} placeholderTextColor={t.textFaint}
            keyboardType={f.type === 'number' ? 'numeric' : 'default'} multiline={f.type === 'text' || f.type === 'json' || f.type === 'code'}
            style={[styles.input, { backgroundColor: t.surface, color: t.text }, (f.type === 'text' || f.type === 'json') && { minHeight: 80 }]} />}
      {f.help ? <Text style={{ color: t.textFaint, fontSize: 12 }}>{f.help}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: 16, marginBottom: 12 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  itemIcon: { width: 36, height: 36, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  runBtn: { alignItems: 'center', justifyContent: 'center', width: 34, height: 34, borderRadius: 17 },
  testBtn: { paddingHorizontal: 12, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', minWidth: 70 },
  run: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  statusDot: { width: 9, height: 9, borderRadius: 5 },
  approval: { padding: 14, gap: 10, borderTopWidth: StyleSheet.hairlineWidth },
  input: { borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  opt: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 14 },
});

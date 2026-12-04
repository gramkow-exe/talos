// Automação: agents + flows (synced tables), "Executar agora", pending approvals, recent runs (online).
import { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { Button, Card, Empty, SectionHeader } from '@/components/ui';
import { Icon } from '@/components/Icon';
import { useQuery } from '@/lib/store';
import { all } from '@/lib/db';
import { respond, runNow, statusColor, statusLabel, useRemote, type Approval, type Field, type Run } from '@/lib/automation';
import { palette, useTheme } from '@/lib/theme';
import { dayLabel, timeOf } from '@talos/ui';
import { ymdLocal } from '@/lib/dates';


export default function Automation() {
  const { t } = useTheme();
  const items = useQuery(() => [
    ...all<any>(`SELECT id, name, description, icon, enabled, 'agent' AS kind FROM agents WHERE deleted_at IS NULL`),
    ...all<any>(`SELECT id, name, description, icon, enabled, 'flow' AS kind FROM flows WHERE deleted_at IS NULL`),
  ].sort((a, b) => a.name.localeCompare(b.name)));
  const runs = useRemote<Run[]>('/v2/runs?limit=25', []);
  const approvals = useRemote<Approval[]>('/v2/approvals', []);
  const [running, setRunning] = useState<string | null>(null);
  const offline = !!runs.error;

  const run = async (id: string, name: string) => {
    setRunning(id);
    try {
      const r = await runNow(id);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      runs.reload();
      if (r?.id) router.push(`/run/${r.id}`);
    } catch (e: any) { Alert.alert(`Não foi possível executar “${name}”`, e?.message ?? String(e)); }
    finally { setRunning(null); }
  };

  return (
    <ScrollView style={{ backgroundColor: t.surface }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 12, paddingBottom: 60 }}
      refreshControl={<RefreshControl refreshing={runs.loading} onRefresh={() => { runs.reload(); approvals.reload(); }} />}>
      {offline && (
        <View style={[styles.banner, { backgroundColor: t.card }]}>
          <Icon name="cloudOff" size={16} color={t.textMuted} />
          <Text style={{ color: t.textMuted, flex: 1, fontSize: 14 }}>Mac indisponível. Execuções e aprovações precisam do Mac ligado e alcançável.</Text>
        </View>
      )}

      {approvals.data.length > 0 && (
        <Card>
          <SectionHeader title="Aguardando você" count={approvals.data.length} accent />
          {approvals.data.map((a) => <ApprovalCard key={a.id} a={a} onDone={() => { approvals.reload(); runs.reload(); }} />)}
        </Card>
      )}

      <Card>
        <SectionHeader title="Agentes e fluxos" count={items.length} />
        {items.length === 0 ? <Empty icon="bolt" title="Nada por aqui" text="Crie agentes e fluxos no Mac." /> : null}
        {items.map((it, i) => (
          <View key={it.id} style={[styles.item, i < items.length - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.divider }]}>
            <View style={[styles.itemIcon, { backgroundColor: (it.kind === 'agent' ? palette.purple : palette.teal) + '1F' }]}>
              {it.icon && !/^[a-z-]+$/.test(it.icon) ? <Text style={{ fontSize: 16 }}>{it.icon}</Text> : <Icon name={it.kind === 'agent' ? 'sparkles' : 'flow'} size={16} color={it.kind === 'agent' ? palette.purple : palette.teal} />}
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: t.text, fontSize: 16, fontWeight: '600' }} numberOfLines={1}>{it.name}</Text>
              <Text style={{ color: t.textMuted, fontSize: 13 }} numberOfLines={2}>{it.kind === 'agent' ? 'Agente' : 'Fluxo'}{it.enabled ? '' : ' · desativado'}{it.description ? ` · ${it.description}` : ''}</Text>
            </View>
            <Pressable onPress={() => run(it.id, it.name)} disabled={running === it.id} style={({ pressed }) => [styles.runBtn, { backgroundColor: t.accentSoft, opacity: pressed ? 0.7 : 1 }]}>
              {running === it.id ? <ActivityIndicator size="small" color={t.accent} /> : <><Icon name="play" size={11} color={t.accent} /><Text style={{ color: t.accent, fontWeight: '700', fontSize: 13 }}>Executar</Text></>}
            </Pressable>
          </View>
        ))}
      </Card>

      <Card>
        <SectionHeader title="Execuções recentes" count={runs.data.length || undefined} />
        {runs.data.length === 0 && !offline ? <Empty icon="clock" title="Nenhuma execução ainda" /> : null}
        {runs.data.map((r, i) => (
          <Pressable key={r.id} onPress={() => router.push(`/run/${r.id}`)} style={({ pressed }) => [styles.run, { backgroundColor: pressed ? t.surface : t.card }, i < runs.data.length - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.divider }]}>
            <View style={[styles.statusDot, { backgroundColor: statusColor(r.status, t) }]} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.text, fontSize: 15, fontWeight: '500' }} numberOfLines={1}>{r.flowName}</Text>
              <Text style={{ color: t.textMuted, fontSize: 12 }}>{statusLabel[r.status] ?? r.status} · {dayLabel(ymdLocal(new Date(r.createdAt)))} {timeOf(r.createdAt)}</Text>
            </View>
            <Icon name="chevronRight" size={12} color={t.textFaint} />
          </Pressable>
        ))}
      </Card>
    </ScrollView>
  );
}

function ApprovalCard({ a, onDone }: { a: Approval; onDone: () => void }) {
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
      {f.type === 'boolean' ? <Switch value={!!value} onValueChange={onChange} trackColor={{ true: t.accent }} />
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
  runBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, height: 32, borderRadius: 16, minWidth: 90, justifyContent: 'center' },
  run: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  statusDot: { width: 9, height: 9, borderRadius: 5 },
  approval: { padding: 14, gap: 10, borderTopWidth: StyleSheet.hairlineWidth },
  input: { borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  opt: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 14 },
});

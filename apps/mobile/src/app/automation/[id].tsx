// One agent/flow: schedule and next runs, on/off, "Executar agora" and its run history (results).
import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { Button, Card, Empty, SectionHeader, Toggle } from '@/components/ui';
import { api } from '@/lib/api';
import { runNow, useRemote, type Run } from '@/lib/automation';
import { useTheme } from '@/lib/theme';
import { RunRow, whenLabel, type Automation } from '../(tabs)/automation';

export default function AutomationDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTheme();
  const autos = useRemote<Automation[]>('/v2/automations', []);
  const runs = useRemote<Run[]>(`/v2/runs?source=${encodeURIComponent(id)}&limit=40`, []);
  const a = autos.data.find((x) => x.id === id);
  const [enabled, setEnabled] = useState(false);
  const [running, setRunning] = useState(false);
  useEffect(() => { if (a) setEnabled(a.enabled); }, [a?.enabled]);

  const toggle = async (v: boolean) => {
    setEnabled(v); Haptics.selectionAsync().catch(() => {});
    try { await api(`/v2/automations/${encodeURIComponent(id)}`, { method: 'PUT', body: { enabled: v } }); autos.reload(); }
    catch (e: any) { setEnabled(!v); Alert.alert('Não foi possível alterar', e?.message ?? String(e)); }
  };
  const run = async () => {
    setRunning(true);
    try {
      const r: any = await runNow(id); Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {}); runs.reload(); autos.reload();
      if (r?.id) router.push(`/run/${r.id}`);
      else if (a?.kind === 'system') Alert.alert(a.name, r?.queued ? `${r.queued} áudio${r.queued > 1 ? 's' : ''} na fila do Mac.` : 'Nenhum áudio pendente.');
    }
    catch (e: any) { Alert.alert('Não foi possível executar', e?.message ?? String(e)); }
    finally { setRunning(false); }
  };

  if (!a) {
    return (
      <>
        <Stack.Screen options={{ title: 'Automação' }} />
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: t.surface }}>
          {autos.loading ? <ActivityIndicator /> : <Empty icon="cloudOff" title={autos.error ? 'Mac indisponível' : 'Não encontrado'} text={autos.error ?? undefined} />}
        </View>
      </>
    );
  }

  const next = a.schedules.flatMap((s) => s.next).sort().slice(0, 3);
  return (
    <>
      <Stack.Screen options={{ title: a.name }} />
      <ScrollView style={{ backgroundColor: t.surface }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 12, paddingBottom: 60 }}
        refreshControl={<RefreshControl refreshing={runs.loading} onRefresh={() => { autos.reload(); runs.reload(); }} />}>
        <Card>
          <View style={styles.head}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: t.textMuted, fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.4 }}>{a.kind === 'agent' ? 'Agente' : a.kind === 'system' ? 'Automação embutida' : 'Fluxo'}</Text>
              {a.description ? <Text style={{ color: t.text, fontSize: 15, lineHeight: 21 }}>{a.description}</Text> : null}
              <Text style={{ color: t.textMuted, fontSize: 13 }}>Gatilhos: {a.triggers.map((x) => x.label).join(', ') || '—'}</Text>
            </View>
            <View style={{ alignItems: 'center', gap: 4 }}>
              <Toggle value={enabled} onValueChange={toggle} />
              <Text style={{ color: t.textFaint, fontSize: 11 }}>{enabled ? 'Ativo' : 'Pausado'}</Text>
            </View>
          </View>
          {a.schedules.length > 0 && (
            <View style={[styles.sched, { borderTopColor: t.divider }]}>
              <Text style={{ color: t.textMuted, fontSize: 13, fontWeight: '600' }}>Próximas execuções</Text>
              {!enabled ? <Text style={{ color: t.textFaint, fontSize: 14 }}>Pausado — não vai rodar até ser ativado.</Text>
                : next.map((n) => <Text key={n} style={{ color: t.text, fontSize: 15 }}>{whenLabel(n)}</Text>)}
              <Text style={{ color: t.textFaint, fontSize: 12 }}>cron: {a.schedules.map((s) => s.cron).join(' · ')}</Text>
            </View>
          )}
          <View style={{ padding: 12, paddingTop: 4 }}>
            <Button label={running ? 'Executando…' : 'Executar agora'} icon="play" onPress={run} loading={running} />
          </View>
        </Card>

        {a.kind === 'system' ? (
          <Card>
            <SectionHeader title="Situação" />
            <View style={styles.stats}>
              <View style={styles.stat}><Text style={[styles.statNum, { color: t.text }]}>{a.processed ?? 0}</Text><Text style={{ color: t.textMuted, fontSize: 13 }}>áudios resumidos</Text></View>
              <View style={styles.stat}><Text style={[styles.statNum, { color: a.pending ? t.accent : t.text }]}>{a.pending ?? 0}</Text><Text style={{ color: t.textMuted, fontSize: 13 }}>na fila</Text></View>
            </View>
            <Text style={{ color: t.textFaint, fontSize: 12, paddingHorizontal: 16, paddingBottom: 12 }}>Transcrição com whisper.cpp e resumo com o Claude Code, ambos no Mac. Gravou sem conexão? O áudio sobe na próxima sincronização e entra na fila sozinho.</Text>
          </Card>
        ) : (
        <Card>
          <SectionHeader title="Execuções" count={runs.data.length || undefined} />
          {runs.data.length === 0 ? <Empty icon="clock" title="Nenhuma execução ainda" /> : null}
          {runs.data.map((r, i) => <RunRow key={r.id} r={r} last={i === runs.data.length - 1} />)}
        </Card>
        )}
        {a.lastRun?.error ? <Text style={{ color: t.danger, fontSize: 13, paddingHorizontal: 8 }}>Último erro: {a.lastRun.error}</Text> : null}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', gap: 12, padding: 14 },
  stats: { flexDirection: 'row', paddingHorizontal: 16, paddingVertical: 10, gap: 12 },
  stat: { flex: 1, gap: 2 },
  statNum: { fontSize: 28, fontWeight: '800', letterSpacing: -0.5 },
  sched: { gap: 4, paddingHorizontal: 14, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth },
});

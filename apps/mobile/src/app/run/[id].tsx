// Run detail: status, result (Markdown) and steps.
import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { dayLabel, timeOf } from '@talos/ui';
import { Card, Empty, SectionHeader } from '@/components/ui';
import { Markdown } from '@/components/Markdown';
import { Icon } from '@/components/Icon';
import { resultText, statusColor, statusLabel, useRemote, type Run } from '@/lib/automation';
import { ymdLocal } from '@/lib/dates';
import { useTheme } from '@/lib/theme';

const dur = (a: string | null, b: string | null) => { if (!a || !b) return ''; const s = Math.round((Date.parse(b) - Date.parse(a)) / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}min ${s % 60}s`; };

export default function RunDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTheme();
  const { data: run, error, loading, reload } = useRemote<Run | null>(`/v2/runs/${id}`, null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (!run) return <View style={{ flex: 1, backgroundColor: t.surface }}>{error ? <Empty icon="cloudOff" title="Não foi possível carregar" text={error} /> : null}</View>;
  const text = resultText(run);
  return (
    <ScrollView style={{ backgroundColor: t.surface }} contentContainerStyle={{ padding: 12, paddingBottom: 60 }} refreshControl={<RefreshControl refreshing={loading} onRefresh={reload} />}>
      <Stack.Screen options={{ title: run.flowName }} />
      <View style={styles.head}>
        <View style={[styles.badge, { backgroundColor: statusColor(run.status, t) + '22' }]}>
          <View style={[styles.dot, { backgroundColor: statusColor(run.status, t) }]} />
          <Text style={{ color: statusColor(run.status, t), fontWeight: '700', fontSize: 13 }}>{statusLabel[run.status] ?? run.status}</Text>
        </View>
        <Text style={{ color: t.textMuted, fontSize: 13 }}>{dayLabel(ymdLocal(new Date(run.createdAt)))} {timeOf(run.createdAt)}{run.finishedAt ? ` · ${dur(run.startedAt, run.finishedAt)}` : ''}</Text>
      </View>
      {run.error ? <Card style={{ padding: 14 }}><Text selectable style={{ color: t.danger, fontSize: 14 }}>{run.error}</Text></Card> : null}
      {text && !run.error ? <Card style={{ padding: 16 }}><Markdown text={text} /></Card> : null}
      <Card>
        <SectionHeader title="Etapas" count={run.steps?.length ?? 0} />
        {(run.steps ?? []).map((s, i) => (
          <Pressable key={s.id} onPress={() => setOpen((o) => ({ ...o, [s.id]: !o[s.id] }))} style={[styles.step, i < (run.steps?.length ?? 0) - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.divider }]}>
            <View style={styles.stepTop}>
              <View style={[styles.dot, { backgroundColor: statusColor(s.status, t) }]} />
              <Text style={{ color: t.text, fontSize: 15, flex: 1 }} numberOfLines={1}>{s.nodeName}</Text>
              <Text style={{ color: t.textFaint, fontSize: 12 }}>{dur(s.startedAt, s.finishedAt)}</Text>
              <Icon name={open[s.id] ? 'chevronDown' : 'chevronRight'} size={11} color={t.textFaint} />
            </View>
            {s.error ? <Text style={{ color: t.danger, fontSize: 13 }}>{s.error}</Text> : null}
            {open[s.id] ? <Text selectable style={[styles.mono, { color: t.textMuted, backgroundColor: t.surface }]}>{(s.log ? s.log + '\n' : '') + (s.output != null ? JSON.stringify(s.output, null, 2) : '').slice(0, 3000)}</Text> : null}
          </Pressable>
        ))}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 4, paddingBottom: 12 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, height: 26, borderRadius: 13 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  step: { paddingHorizontal: 14, paddingVertical: 11, gap: 6 },
  stepTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  mono: { fontFamily: 'Menlo', fontSize: 11, padding: 8, borderRadius: 8 },
});

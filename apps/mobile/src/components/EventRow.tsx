import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { timeOf } from '@talos/ui';
import { palette, useTheme } from '@/lib/theme';
import type { EventRow as Ev } from '@/lib/queries';
import { Icon } from './Icon';

export const eventColor = (e: { color?: string | null }) => (e.color && e.color.startsWith('#') ? e.color : palette.blue);

export function EventRow({ ev, last }: { ev: Ev; last?: boolean }) {
  const { t } = useTheme();
  const c = eventColor(ev);
  const now = Date.now();
  const live = !ev.all_day && Date.parse(ev.start_at) <= now && Date.parse(ev.end_at) > now;
  return (
    <Pressable onPress={() => router.push(`/event/${ev.id}`)} style={({ pressed }) => [s.row, { backgroundColor: pressed ? t.surface : t.card }]}>
      <View style={[s.bar, { backgroundColor: c }]} />
      <View style={[s.body, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.divider }]}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[s.title, { color: t.text }]} numberOfLines={1}>{ev.title}</Text>
          <View style={s.metaRow}>
            <Text style={[s.meta, { color: live ? t.accent : t.textMuted }]}>{ev.all_day ? 'Dia inteiro' : `${timeOf(ev.start_at)} – ${timeOf(ev.end_at)}`}{live ? ' · agora' : ''}</Text>
            {ev.location ? <Text style={[s.meta, { color: t.textFaint, flexShrink: 1 }]} numberOfLines={1}>· {ev.location}</Text> : null}
          </View>
        </View>
        {ev.meeting_url ? <View style={[s.join, { backgroundColor: live ? t.accent : t.surface }]}><Icon name="video" size={13} color={live ? '#fff' : t.textMuted} /></View> : null}
      </View>
    </Pressable>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'stretch', paddingLeft: 14 },
  bar: { width: 4, borderRadius: 2, marginVertical: 10, marginRight: 12 },
  body: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingVertical: 11, paddingRight: 14, gap: 10 },
  title: { fontSize: 16, fontWeight: '500' },
  metaRow: { flexDirection: 'row', gap: 4 },
  meta: { fontSize: 12, fontWeight: '500' },
  join: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
});

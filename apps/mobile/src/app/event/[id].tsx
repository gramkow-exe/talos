import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { dayLabel, timeOf } from '@talos/ui';
import { Button, Card, Empty, Row } from '@/components/ui';
import { eventColor } from '@/components/EventRow';
import { useQuery } from '@/lib/store';
import { one } from '@/lib/db';
import { ymdOf } from '@/lib/queries';
import { useTheme } from '@/lib/theme';

export default function EventDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTheme();
  const ev = useQuery(() => one<any>('SELECT e.*, c.name AS calendar_name, c.color AS color FROM events e LEFT JOIN calendars c ON c.id = e.calendar_id WHERE e.id = ?', id), [id]);
  if (!ev) return <Empty icon="calendar" title="Evento não encontrado" />;
  const attendees: any[] = (() => { try { return JSON.parse(ev.attendees || '[]'); } catch { return []; } })();
  const start = new Date(ev.start_at), end = new Date(ev.end_at);
  const when = ev.all_day ? `${dayLabel(ev.start_at.slice(0, 10))} · dia inteiro` : `${dayLabel(ymdOf(start))} · ${timeOf(ev.start_at)} – ${timeOf(ev.end_at)}${ymdOf(start) !== ymdOf(end) ? ` (${dayLabel(ymdOf(end))})` : ''}`;
  return (
    <ScrollView style={{ backgroundColor: t.surface }} contentContainerStyle={{ padding: 14, gap: 4 }}>
      <View style={styles.head}>
        <View style={[styles.bar, { backgroundColor: eventColor(ev) }]} />
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: t.text }]}>{ev.title}</Text>
          <Text style={[styles.when, { color: t.textMuted }]}>{when}</Text>
        </View>
      </View>
      {ev.meeting_url ? <Button label="Entrar na reunião" icon="video" onPress={() => Linking.openURL(ev.meeting_url)} style={{ marginBottom: 12 }} /> : null}
      <Card padded={false}>
        {ev.calendar_name ? <Row icon="calendar" iconColor={eventColor(ev)} label="Calendário" value={ev.calendar_name} /> : null}
        {ev.location ? <Row icon="location" label={ev.location} onPress={() => Linking.openURL(`http://maps.apple.com/?q=${encodeURIComponent(ev.location)}`)} /> : null}
        {ev.meeting_url ? <Row icon="link" label={ev.meeting_url} onPress={() => Linking.openURL(ev.meeting_url)} last /> : null}
      </Card>
      {attendees.length > 0 && (
        <Card padded={false}>
          {attendees.map((a, i) => <Row key={i} icon="person" label={a.name || a.email || String(a)} value={a.status === 'accepted' ? 'confirmado' : a.status === 'declined' ? 'recusou' : null} last={i === attendees.length - 1} />)}
        </Card>
      )}
      {ev.description ? <Card><Text selectable style={[styles.desc, { color: t.text }]}>{ev.description.replace(/<[^>]+>/g, '')}</Text></Card> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', gap: 12, paddingVertical: 10, marginBottom: 6 },
  bar: { width: 5, borderRadius: 3 },
  title: { fontSize: 26, fontWeight: '800', letterSpacing: -0.5 },
  when: { fontSize: 15, marginTop: 4 },
  desc: { fontSize: 15, lineHeight: 21, padding: 14 },
});

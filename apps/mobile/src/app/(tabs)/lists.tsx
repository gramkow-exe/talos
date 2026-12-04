// Listas: Inbox + user lists with open counts.
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Card, HeaderButton, Screen, SectionHeader } from '@/components/ui';
import { Icon } from '@/components/Icon';
import { Prompt } from '@/components/Prompt';
import { useQuery } from '@/lib/store';
import { lists, overdueTasks, tasksDue, todayYmd } from '@/lib/queries';
import { createList } from '@/lib/actions';
import { pill, useTheme } from '@/lib/theme';

export default function Lists() {
  const { t, scheme } = useTheme();
  const [creating, setCreating] = useState(false);
  const data = useQuery(() => ({ lists: lists(), today: tasksDue(todayYmd()).filter((x) => x.status === 'todo').length + overdueTasks(todayYmd()).length }));
  const inbox = data.lists.filter((l) => l.system_key === 'inbox');
  const others = data.lists.filter((l) => l.system_key !== 'inbox' && l.open_count > 0);
  const empty = data.lists.filter((l) => l.system_key !== 'inbox' && !l.open_count);

  const item = (l: any, i: number, arr: any[]) => {
    const isInbox = l.system_key === 'inbox';
    const p = pill(l.name, l.color, scheme);
    return (
      <Pressable key={l.id} onPress={() => router.push(`/list/${l.id}`)} style={({ pressed }) => [styles.row, { backgroundColor: pressed ? t.surface : t.card }]}>
        <View style={[styles.icon, { backgroundColor: isInbox ? t.accentSoft : p.bg }]}>
          {isInbox ? <Icon name="inbox" size={15} color={t.accent} /> : <View style={[styles.dot, { backgroundColor: p.fg }]} />}
        </View>
        <View style={[styles.body, i < arr.length - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.divider }]}>
          <Text style={[styles.name, { color: l.open_count || isInbox ? t.text : t.textMuted }]} numberOfLines={1}>{l.name}</Text>
          <Text style={[styles.count, { color: t.textFaint }]}>{l.open_count || ''}</Text>
          <Icon name="chevronRight" size={12} color={t.textFaint} />
        </View>
      </Pressable>
    );
  };

  return (
    <Screen title="Listas" right={<HeaderButton icon="plus" label="Nova lista" onPress={() => setCreating(true)} />}>
      <Card>
        {inbox.map(item)}
        <Pressable onPress={() => router.push('/')} style={({ pressed }) => [styles.row, { backgroundColor: pressed ? t.surface : t.card }]}>
          <View style={[styles.icon, { backgroundColor: t.accent }]}><Icon name="sun" size={14} color="#fff" /></View>
          <View style={styles.body}>
            <Text style={[styles.name, { color: t.text }]}>Hoje</Text>
            <Text style={[styles.count, { color: t.textFaint }]}>{data.today || ''}</Text>
            <Icon name="chevronRight" size={12} color={t.textFaint} />
          </View>
        </Pressable>
      </Card>
      <Card>
        <SectionHeader title="Com pendências" count={others.length} />
        {others.map(item)}
        {others.length === 0 ? <Text style={{ color: t.textFaint, paddingHorizontal: 16, paddingVertical: 12 }}>Nada pendente nas suas listas.</Text> : null}
      </Card>
      <Card>
        {empty.length > 0 && <SectionHeader title="Sem pendências" count={empty.length} />}
        {empty.map(item)}
        <Pressable onPress={() => setCreating(true)} style={({ pressed }) => [styles.row, { backgroundColor: pressed ? t.surface : t.card }]}>
          <View style={[styles.icon, { backgroundColor: t.surface }]}><Icon name="plus" size={14} color={t.textMuted} /></View>
          <View style={styles.body}><Text style={[styles.name, { color: t.textMuted }]}>Nova lista</Text></View>
        </Pressable>
      </Card>
      <Prompt visible={creating} title="Nova lista" placeholder="Nome da lista" onCancel={() => setCreating(false)}
        onSubmit={(name) => { setCreating(false); const id = createList(name); router.push(`/list/${id}`); }} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingLeft: 14 },
  icon: { width: 30, height: 30, borderRadius: 9, alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  body: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 14, paddingRight: 14 },
  name: { flex: 1, fontSize: 16, fontWeight: '500' },
  count: { fontSize: 15 },
});

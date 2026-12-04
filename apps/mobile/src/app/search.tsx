// Buscar: local LIKE search over tasks, notes/blocks and events (works offline).
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { Card, Empty, SectionHeader } from '@/components/ui';
import { Icon, type IconName } from '@/components/Icon';
import { useQuery } from '@/lib/store';
import { search, type SearchHit } from '@/lib/queries';
import { useTheme } from '@/lib/theme';

const GROUPS: { type: SearchHit['type']; title: string; icon: IconName }[] = [
  { type: 'task', title: 'Tarefas', icon: 'checkbox' }, { type: 'note', title: 'Notas', icon: 'note' }, { type: 'event', title: 'Eventos', icon: 'calendar' },
];

export default function Search() {
  const { t } = useTheme();
  const [q, setQ] = useState('');
  const hits = useQuery(() => (q.trim().length >= 2 ? search(q) : []), [q]);
  const open = (h: SearchHit) => router.push(h.type === 'task' ? `/task/${h.id}` : h.type === 'note' ? `/note/${h.id}` : `/event/${h.id}`);
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.surface }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 12, paddingBottom: 60 }}>
      <View style={[styles.search, { backgroundColor: t.card }]}>
        <Icon name="search" size={16} color={t.textMuted} />
        <TextInput autoFocus value={q} onChangeText={setQ} placeholder="Tarefas, notas, eventos…" placeholderTextColor={t.textFaint} style={[styles.input, { color: t.text }]} clearButtonMode="while-editing" returnKeyType="search" />
      </View>
      {q.trim().length >= 2 && hits.length === 0 ? <Empty icon="search" title="Nada encontrado" text={`Nenhum resultado para “${q.trim()}”.`} /> : null}
      {GROUPS.map((g) => {
        const items = hits.filter((h) => h.type === g.type);
        if (!items.length) return null;
        return (
          <Card key={g.type}>
            <SectionHeader title={g.title} count={items.length} />
            {items.map((h, i) => (
              <Pressable key={h.id} onPress={() => open(h)} style={({ pressed }) => [styles.row, { backgroundColor: pressed ? t.surface : t.card }]}>
                <Icon name={g.icon} size={15} color={t.textMuted} />
                <View style={[styles.body, i < items.length - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.divider }]}>
                  <Text style={{ color: t.text, fontSize: 16 }} numberOfLines={1}>{h.title}</Text>
                  {h.subtitle ? <Text style={{ color: t.textMuted, fontSize: 13 }} numberOfLines={2}>{h.subtitle}</Text> : null}
                </View>
              </Pressable>
            ))}
          </Card>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, height: 46, borderRadius: 14, marginBottom: 12 },
  input: { flex: 1, fontSize: 17 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingLeft: 16, paddingTop: 13 },
  body: { flex: 1, paddingBottom: 12, paddingRight: 16, gap: 2 },
});

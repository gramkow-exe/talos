// Horizontal date strip (Today screen): weekday + day number, dot when the day has items.
import { useEffect, useMemo, useRef } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';
import * as Haptics from 'expo-haptics';
import { fromYmd, weekdayShort } from '@talos/ui';
import { useTheme } from '@/lib/theme';
import { addDaysYmd, taskCountsByDay, todayYmd } from '@/lib/queries';
import { useQuery } from '@/lib/store';

const W = 48;

export function DateStrip({ selected, onSelect }: { selected: string; onSelect: (ymd: string) => void }) {
  const { t } = useTheme();
  const today = todayYmd();
  const start = addDaysYmd(today, -3);
  const days = useMemo(() => Array.from({ length: 24 }, (_, i) => addDaysYmd(start, i)), [start]);
  const counts = useQuery(() => taskCountsByDay(days[0], addDaysYmd(days[days.length - 1], 1)), [start]);
  const ref = useRef<ScrollViewInstance>(null);
  useEffect(() => { setTimeout(() => ref.current?.scrollTo({ x: 2 * (W + 6), animated: false }), 0); }, []);
  return (
    <ScrollView ref={ref} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 4, gap: 6, paddingBottom: 12 }}>
      {days.map((d) => {
        const sel = d === selected, isToday = d === today, date = fromYmd(d);
        return (
          <Pressable key={d} onPress={() => { Haptics.selectionAsync().catch(() => {}); onSelect(d); }}
            style={[s.day, { backgroundColor: sel ? (isToday ? t.accent : t.card) : t.chromeHover }]}>
            <Text style={[s.wd, { color: sel ? (isToday ? '#ffffffcc' : t.textMuted) : t.chromeMuted }]}>{weekdayShort(date)}</Text>
            <Text style={[s.num, { color: sel ? (isToday ? '#fff' : t.text) : isToday ? t.accent : t.chromeText }]}>{date.getDate()}</Text>
            <View style={[s.dot, { backgroundColor: counts[d] ? (sel ? (isToday ? '#fff' : t.accent) : t.chromeMuted) : 'transparent' }]} />
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  day: { width: W, height: 66, borderRadius: 16, alignItems: 'center', justifyContent: 'center', gap: 2 },
  wd: { fontSize: 11, fontWeight: '600', textTransform: 'uppercase' },
  num: { fontSize: 19, fontWeight: '700' },
  dot: { width: 4, height: 4, borderRadius: 2, marginTop: 2 },
});

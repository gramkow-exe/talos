// Agenda: "Lista" (next 14 days, ex-Próximos) or a day / 3-day / week time grid from local `events`
// (+ tasks with due dates).
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type ScrollViewInstance } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { fromYmd, monthName, timeOf, weekdayShort } from '@talos/ui';
import { SyncBadge } from '@/components/ui';
import { UpcomingList } from '@/components/UpcomingList';
import { Icon } from '@/components/Icon';
import { eventColor } from '@/components/EventRow';
import { useQuery } from '@/lib/store';
import { addDaysYmd, eventsBetween, tasksBetween, todayYmd, ymdOf, type EventRow, type Task } from '@/lib/queries';
import { priorityColor, useTheme } from '@/lib/theme';

const HOUR = 54;
const GUTTER = 44;
type Mode = 'list' | 1 | 3 | 7;
let lastMode: Mode = 'list';

function startOfWeek(ymd: string) { const d = fromYmd(ymd); const wd = (d.getDay() + 6) % 7; return addDaysYmd(ymd, -wd); }

/** Overlapping events side by side. */
function layout(evs: EventRow[]) {
  const items = evs.map((e) => ({ e, s: Date.parse(e.start_at), en: Math.max(Date.parse(e.end_at), Date.parse(e.start_at) + 20 * 60_000), col: 0, cols: 1 }));
  items.sort((a, b) => a.s - b.s);
  let group: typeof items = [];
  let end = 0;
  const flush = () => { const n = Math.max(1, ...group.map((g) => g.col + 1)); group.forEach((g) => (g.cols = n)); group = []; };
  for (const it of items) {
    if (group.length && it.s >= end) flush();
    const used = new Set(group.filter((g) => g.en > it.s).map((g) => g.col));
    let c = 0; while (used.has(c)) c++;
    it.col = c; group.push(it); end = Math.max(end, it.en);
  }
  flush();
  return items;
}

export default function Calendar() {
  const { t } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const today = todayYmd();
  const [mode, setModeState] = useState<Mode>(lastMode);
  const setMode = (m: Mode) => { lastMode = m; setModeState(m); };
  const span = mode === 'list' ? 1 : mode;
  const [anchor, setAnchor] = useState(today);
  const start = mode === 7 ? startOfWeek(anchor) : anchor;
  const days = Array.from({ length: span }, (_, i) => addDaysYmd(start, i));
  const end = addDaysYmd(start, span);
  const data = useQuery(() => ({ events: eventsBetween(start, end), tasks: tasksBetween(start, end) }), [start, end]);
  const scroll = useRef<ScrollViewInstance>(null);
  useEffect(() => { const h = Math.max(0, new Date().getHours() - 1); setTimeout(() => scroll.current?.scrollTo({ y: h * HOUR, animated: false }), 50); }, []);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(i); }, []);

  const colW = (width - 24 - GUTTER) / span;
  const shift = (dir: number) => { Haptics.selectionAsync().catch(() => {}); setAnchor(addDaysYmd(anchor, dir * span)); };
  const first = fromYmd(start);
  const allDay = (d: string) => [
    ...data.events.filter((e) => e.all_day && e.start_at.slice(0, 10) <= d && (e.end_at.slice(0, 10) > d || e.start_at.slice(0, 10) === d)),
  ];
  const untimed = (d: string) => data.tasks.filter((x) => x.due_date === d && !x.due_time);
  const hasAllDay = days.some((d) => allDay(d).length || untimed(d).length);

  return (
    <View style={{ flex: 1, backgroundColor: t.chrome, paddingTop: insets.top + 8 }}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.year, { color: t.chromeMuted }]}>{first.getFullYear()}</Text>
          <Text style={[styles.title, { color: t.chromeText }]}>{monthName(first)}</Text>
        </View>
        <SyncBadge />
      </View>
      <View style={styles.toolbar}>
        <View style={[styles.segment, { backgroundColor: t.chromeHover }]}>
          {(['list', 1, 3, 7] as Mode[]).map((m) => (
            <Pressable key={m} onPress={() => { Haptics.selectionAsync().catch(() => {}); setMode(m); }} style={[styles.segBtn, mode === m && { backgroundColor: t.card }]}>
              <Text style={[styles.segText, { color: mode === m ? t.text : t.chromeMuted }]}>{m === 'list' ? 'Lista' : m === 1 ? 'Dia' : m === 3 ? '3 dias' : 'Semana'}</Text>
            </Pressable>
          ))}
        </View>
        <View style={{ flex: 1 }} />
        {mode !== 'list' && <>
        <Pressable onPress={() => shift(-1)} hitSlop={8} style={[styles.nav, { backgroundColor: t.chromeHover }]}><Icon name="chevronLeft" size={15} color={t.chromeText} /></Pressable>
        <Pressable onPress={() => setAnchor(today)} style={[styles.todayBtn, { backgroundColor: t.chromeHover }]}><Text style={{ color: t.accent, fontWeight: '700', fontSize: 13 }}>Hoje</Text></Pressable>
        <Pressable onPress={() => shift(1)} hitSlop={8} style={[styles.nav, { backgroundColor: t.chromeHover }]}><Icon name="chevronRight" size={15} color={t.chromeText} /></Pressable>
        </>}
      </View>

      {mode === 'list' ? (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 12, paddingTop: 4, paddingBottom: insets.bottom + 120 }}>
          <UpcomingList />
        </ScrollView>
      ) : (

      <View style={[styles.card, { backgroundColor: t.card }]}>
        <View style={[styles.daysRow, { borderBottomColor: t.divider }]}>
          <View style={{ width: GUTTER }} />
          {days.map((d) => {
            const isT = d === today, date = fromYmd(d);
            return (
              <Pressable key={d} style={[styles.dayHead, { width: colW }]} onPress={() => { setMode(1); setAnchor(d); }}>
                <Text style={[styles.dayWd, { color: isT ? t.accent : t.textMuted }]}>{weekdayShort(date)}</Text>
                <View style={[styles.dayNum, isT && { backgroundColor: t.accent }]}><Text style={{ fontSize: mode === 7 ? 15 : 17, fontWeight: '700', color: isT ? '#fff' : t.text }}>{date.getDate()}</Text></View>
              </Pressable>
            );
          })}
        </View>
        {hasAllDay && (
          <View style={[styles.allDayRow, { borderBottomColor: t.divider }]}>
            <Text style={[styles.gutterText, { width: GUTTER, color: t.textFaint, paddingTop: 4 }]}>dia</Text>
            {days.map((d) => (
              <View key={d} style={{ width: colW, paddingHorizontal: 2, gap: 2 }}>
                {allDay(d).map((e) => (
                  <Pressable key={e.id} onPress={() => router.push(`/event/${e.id}`)} style={[styles.allDayItem, { backgroundColor: eventColor(e) + '26' }]}>
                    <Text numberOfLines={1} style={[styles.evTitle, { color: eventColor(e) }]}>{e.title}</Text>
                  </Pressable>
                ))}
                {untimed(d).map((x) => <TaskChip key={x.id} task={x} />)}
              </View>
            ))}
          </View>
        )}
        <ScrollView ref={scroll} contentContainerStyle={{ paddingBottom: insets.bottom + 110 }} showsVerticalScrollIndicator={false}>
          <View style={{ height: HOUR * 24, flexDirection: 'row' }}>
            <View style={{ width: GUTTER }}>
              {Array.from({ length: 24 }, (_, h) => <Text key={h} style={[styles.gutterText, { position: 'absolute', top: h * HOUR - 7, color: t.textFaint }]}>{h ? `${String(h).padStart(2, '0')}:00` : ''}</Text>)}
            </View>
            {days.map((d) => {
              const dayStart = fromYmd(d).getTime();
              const timed = layout(data.events.filter((e) => !e.all_day && Date.parse(e.start_at) < dayStart + 86400_000 && Date.parse(e.end_at) > dayStart));
              const tasks = data.tasks.filter((x) => x.due_date === d && x.due_time);
              const isT = d === today;
              return (
                <View key={d} style={{ width: colW, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: t.divider }}>
                  {Array.from({ length: 24 }, (_, h) => <View key={h} style={{ position: 'absolute', top: h * HOUR, left: 0, right: 0, height: StyleSheet.hairlineWidth, backgroundColor: t.divider }} />)}
                  {timed.map(({ e, s, en, col, cols }) => {
                    const top = Math.max(0, (s - dayStart) / 3600_000) * HOUR;
                    const h = Math.max(22, (Math.min(en, dayStart + 86400_000) - Math.max(s, dayStart)) / 3600_000 * HOUR - 2);
                    const c = eventColor(e);
                    return (
                      <Pressable key={e.id} onPress={() => router.push(`/event/${e.id}`)}
                        style={[styles.event, { top, height: h, left: (colW / cols) * col + 1, width: colW / cols - 3, backgroundColor: c + '22', borderLeftColor: c }]}>
                        <Text numberOfLines={h > 40 ? 2 : 1} style={[styles.evTitle, { color: t.text }]}>{e.title}</Text>
                        {h > 38 && mode !== 7 ? <Text numberOfLines={1} style={[styles.evTime, { color: t.textMuted }]}>{timeOf(e.start_at)}{e.location ? ` · ${e.location}` : ''}</Text> : null}
                      </Pressable>
                    );
                  })}
                  {tasks.map((x) => {
                    const [hh, mm] = String(x.due_time).split(':').map(Number);
                    return <View key={x.id} style={{ position: 'absolute', top: (hh + mm / 60) * HOUR, left: 2, right: 2 }}><TaskChip task={x} /></View>;
                  })}
                  {isT && (() => { const n = new Date(now); const y = (n.getHours() + n.getMinutes() / 60) * HOUR; return (
                    <View pointerEvents="none" style={{ position: 'absolute', top: y - 1, left: -3, right: 0, flexDirection: 'row', alignItems: 'center' }}>
                      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: t.accent }} />
                      <View style={{ flex: 1, height: 2, backgroundColor: t.accent }} />
                    </View>); })()}
                </View>
              );
            })}
          </View>
        </ScrollView>
      </View>
      )}
    </View>
  );
}

function TaskChip({ task }: { task: Task }) {
  const { t } = useTheme();
  const c = priorityColor(task.priority, t);
  return (
    <Pressable onPress={() => router.push(`/task/${task.id}`)} style={[styles.taskChip, { backgroundColor: t.surface }]}>
      <View style={[styles.taskDot, { borderColor: c }]} />
      <Text numberOfLines={1} style={[styles.evTitle, { color: t.text, flex: 1 }]}>{task.title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: 20, paddingBottom: 10 },
  year: { fontSize: 13, fontWeight: '600' },
  title: { fontSize: 34, fontWeight: '800', letterSpacing: -0.8 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingBottom: 10 },
  segment: { flexDirection: 'row', borderRadius: 11, padding: 3 },
  segBtn: { paddingHorizontal: 12, height: 28, borderRadius: 8, justifyContent: 'center' },
  segText: { fontSize: 13, fontWeight: '600' },
  nav: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  todayBtn: { paddingHorizontal: 12, height: 32, borderRadius: 16, justifyContent: 'center' },
  card: { flex: 1, marginHorizontal: 12, borderTopLeftRadius: 20, borderTopRightRadius: 20, overflow: 'hidden' },
  daysRow: { flexDirection: 'row', paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  dayHead: { alignItems: 'center', gap: 2 },
  dayWd: { fontSize: 11, fontWeight: '600', textTransform: 'uppercase' },
  dayNum: { minWidth: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  allDayRow: { flexDirection: 'row', paddingVertical: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  allDayItem: { borderRadius: 6, paddingHorizontal: 5, paddingVertical: 3 },
  gutterText: { fontSize: 10, fontWeight: '500', textAlign: 'right', paddingRight: 6, width: GUTTER },
  event: { position: 'absolute', borderRadius: 7, borderLeftWidth: 3, paddingHorizontal: 5, paddingVertical: 3, overflow: 'hidden' },
  evTitle: { fontSize: 12, fontWeight: '600' },
  evTime: { fontSize: 11, marginTop: 1 },
  taskChip: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 6, paddingHorizontal: 4, height: 20 },
  taskDot: { width: 9, height: 9, borderRadius: 5, borderWidth: 1.5 },
});

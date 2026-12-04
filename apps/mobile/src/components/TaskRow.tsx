// Task row: priority-coloured circular checkbox, title, meta line; swipe right to complete,
// swipe left to move to tomorrow or delete.
import { memo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import ReanimatedSwipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { rruleLabel } from '@talos/core';
import { dayLabel } from '@talos/ui';
import { priorityColor, palette, useTheme } from '@/lib/theme';
import { deleteTask, setTaskDone, updateTask } from '@/lib/actions';
import { addDaysYmd, todayYmd, type Task } from '@/lib/queries';
import { Icon } from './Icon';
import { Pill } from './ui';

export function Checkbox({ done, priority, onToggle, size = 22 }: { done: boolean; priority: number; onToggle: () => void; size?: number }) {
  const { t } = useTheme();
  const c = priorityColor(priority, t);
  return (
    <Pressable onPress={onToggle} hitSlop={10} accessibilityRole="checkbox" accessibilityState={{ checked: done }}
      style={[s.check, { width: size, height: size, borderRadius: size / 2, borderColor: done ? t.textFaint : c, backgroundColor: done ? t.textFaint : priority > 0 ? c + '14' : 'transparent' }]}>
      {done ? <Icon name="check" size={size * 0.55} color={t.card} weight="bold" /> : null}
    </Pressable>
  );
}

export function toggleWithHaptic(id: string, done: boolean) {
  if (done) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  else Haptics.selectionAsync().catch(() => {});
  setTaskDone(id, done);
}

const fmtTime = (iso: string) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

export const TaskRow = memo(function TaskRow({ task, showDate, showList = true, indent = 0, last }: { task: Task; showDate?: boolean; showList?: boolean; indent?: number; last?: boolean }) {
  const { t } = useTheme();
  const ref = useRef<SwipeableMethods>(null);
  const done = task.status === 'done';
  const [optimistic, setOptimistic] = useState<boolean | null>(null);
  const isDone = optimistic ?? done;
  const today = todayYmd();
  const overdue = !isDone && task.due_date && task.due_date < today;

  const toggle = () => {
    const next = !isDone;
    setOptimistic(next);
    // Let the check animate before the row moves.
    setTimeout(() => { toggleWithHaptic(task.id, next); setOptimistic(null); }, next ? 350 : 0);
  };

  const meta: React.ReactNode[] = [];
  if (showDate && task.due_date) meta.push(<Text key="d" style={[s.meta, { color: overdue ? t.danger : t.textMuted }]}>{dayLabel(task.due_date)}</Text>);
  if (task.due_time) meta.push(<Text key="t" style={[s.meta, { color: overdue ? t.danger : t.textMuted }]}>{task.due_time}</Text>);
  if (task.remind_at) meta.push(<View key="r" style={s.metaIcon}><Icon name="bell" size={10} color={t.textMuted} /><Text style={[s.meta, { color: t.textMuted }]}>{fmtTime(task.remind_at)}</Text></View>);
  if (task.rrule) meta.push(<View key="rr" style={s.metaIcon}><Icon name="repeat" size={10} color={t.textMuted} /><Text style={[s.meta, { color: t.textMuted }]}>{rruleLabel(task.rrule)}</Text></View>);
  if (task.sub_total) meta.push(<View key="st" style={s.metaIcon}><Icon name="subtask" size={10} color={t.textMuted} /><Text style={[s.meta, { color: t.textMuted }]}>{task.sub_done}/{task.sub_total}</Text></View>);
  if (showList && task.list_name) meta.push(<Pill key="l" label={task.list_name} color={task.list_color} />);

  const renderLeft = () => (
    <View style={[s.action, { backgroundColor: t.success, justifyContent: 'flex-start' }]}>
      <Icon name="check" size={20} color="#fff" weight="bold" /><Text style={s.actionText}>{isDone ? 'Reabrir' : 'Concluir'}</Text>
    </View>
  );
  const renderRight = () => (
    <View style={{ flexDirection: 'row' }}>
      <Pressable style={[s.actionBtn, { backgroundColor: palette.blue }]} onPress={() => { ref.current?.close(); Haptics.selectionAsync().catch(() => {}); updateTask(task.id, { due_date: addDaysYmd(today, 1) }); }}>
        <Icon name="upcoming" size={18} color="#fff" /><Text style={s.actionSmall}>Amanhã</Text>
      </Pressable>
      <Pressable style={[s.actionBtn, { backgroundColor: t.danger }]} onPress={() => { ref.current?.close(); Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {}); deleteTask(task.id); }}>
        <Icon name="trash" size={18} color="#fff" /><Text style={s.actionSmall}>Excluir</Text>
      </Pressable>
    </View>
  );

  return (
    // hitSlop left -32: a drag that starts at the screen edge is the system "back" gesture, not "complete".
    <ReanimatedSwipeable ref={ref} hitSlop={{ left: -32 }} friction={1.6} leftThreshold={70} rightThreshold={40} overshootLeft={false} overshootRight={false}
      renderLeftActions={renderLeft} renderRightActions={renderRight}
      onSwipeableOpen={(dir) => { if (dir === 'right') { ref.current?.close(); toggle(); } }}>
      <Pressable onPress={() => router.push(`/task/${task.id}`)} style={({ pressed }) => [s.row, { backgroundColor: pressed ? t.surface : t.card, paddingLeft: 14 + indent * 22 }]}>
        <View style={s.checkWrap}><Checkbox done={isDone} priority={task.priority} onToggle={toggle} /></View>
        <View style={[s.body, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.divider }]}>
          <Text style={[s.title, { color: isDone ? t.textFaint : t.text }, isDone && s.strike]} numberOfLines={2}>{task.title || 'Sem título'}</Text>
          {meta.length ? <View style={s.metaRow}>{meta}</View> : null}
        </View>
      </Pressable>
    </ReanimatedSwipeable>
  );
});

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', paddingRight: 14 },
  checkWrap: { paddingTop: 13, paddingRight: 12 },
  check: { borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, paddingVertical: 12, gap: 4 },
  title: { fontSize: 16, lineHeight: 21 },
  strike: { textDecorationLine: 'line-through' },
  metaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  meta: { fontSize: 12, fontWeight: '500' },
  metaIcon: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  action: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 22 },
  actionText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  actionBtn: { width: 76, alignItems: 'center', justifyContent: 'center', gap: 3 },
  actionSmall: { color: '#fff', fontWeight: '600', fontSize: 11 },
});

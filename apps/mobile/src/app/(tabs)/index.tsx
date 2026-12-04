// Hoje: greeting, summary chips, date strip, overdue + day tasks, events, habits, reminders.
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { greeting, timeOf } from '@talos/ui';
import { sectionLabel } from '@/lib/dates';
import { Card, Empty, HeaderButton, Screen, SectionHeader } from '@/components/ui';
import { DateStrip } from '@/components/DateStrip';
import { TaskRow, Checkbox } from '@/components/TaskRow';
import { EventRow } from '@/components/EventRow';
import { Icon } from '@/components/Icon';
import { useQuery } from '@/lib/store';
import { addDaysYmd, eventsBetween, habits, lists, overdueTasks, remindersOn, tasksDue, todayYmd } from '@/lib/queries';
import { pill, useTheme } from '@/lib/theme';
import { completeReminder, setTaskDone } from '@/lib/actions';
import { applyLocal } from '@/lib/mutate';
import { remove, upsert } from '@talos/core';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const WEEK = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];

export default function Today() {
  const { t, scheme } = useTheme();
  const today = todayYmd();
  const [day, setDay] = useState(today);
  const isToday = day === today;
  const data = useQuery(() => ({
    overdue: isToday ? overdueTasks(today) : [],
    tasks: tasksDue(day),
    events: eventsBetween(day, addDaysYmd(day, 1)),
    habits: habits(day),
    reminders: remindersOn(day),
    lists: lists().filter((l) => l.open_count > 0),
  }), [day, today]);

  const open = data.tasks.filter((x) => x.status === 'todo');
  const done = data.tasks.filter((x) => x.status === 'done');
  const important = [...data.overdue, ...open].filter((x) => x.priority >= 2).length;
  const habitsLeft = data.habits.filter((h) => !h.done_today).length;
  const summary = [
    data.events.length ? plural(data.events.length, 'evento', 'eventos') : null,
    data.habits.length ? plural(habitsLeft, 'hábito', 'hábitos') : null,
    important ? plural(important, 'importante', 'importantes') : null,
    open.length ? plural(open.length + data.overdue.length, 'tarefa', 'tarefas') : null,
  ].filter(Boolean) as string[];
  const d = new Date();
  const label = sectionLabel(day);

  return (
    <Screen
      title={greeting(d)}
      subtitle={`${WEEK[d.getDay()]}, ${d.getDate()} de ${d.toLocaleDateString('pt-BR', { month: 'long' })}`}
      right={<>
        <HeaderButton icon="search" label="Buscar" onPress={() => router.push('/search')} />
        <HeaderButton icon="bolt" label="Automação" onPress={() => router.push('/automation')} />
        <HeaderButton icon="gear" label="Ajustes" onPress={() => router.push('/settings')} />
      </>}
      header={<>
        {summary.length ? (
          <View style={styles.chips}>
            {summary.map((s) => <View key={s} style={[styles.chip, { backgroundColor: t.chromeHover }]}><Text style={[styles.chipText, { color: t.chromeText }]}>{s}</Text></View>)}
          </View>
        ) : <Text style={[styles.calm, { color: t.chromeMuted }]}>Dia livre. Nada agendado.</Text>}
        <DateStrip selected={day} onSelect={setDay} />
      </>}
    >
      {data.overdue.length > 0 && (
        <Card>
          <SectionHeader title="Atrasadas" count={data.overdue.length} right={<Text style={{ color: t.danger, fontSize: 12, fontWeight: '600' }}>passou do prazo</Text>} />
          {data.overdue.map((task, i) => <TaskRow key={task.id} task={task} showDate last={i === data.overdue.length - 1} />)}
        </Card>
      )}

      <Card>
        <SectionHeader title={label} count={open.length} accent={isToday} />
        {open.length === 0 && done.length === 0 ? <Empty icon="sun" title={isToday ? 'Tudo em dia' : 'Nenhuma tarefa'} text="Toque em + para capturar algo." /> : null}
        {open.map((task, i) => <TaskRow key={task.id} task={task} last={i === open.length - 1 && !done.length} />)}
        {done.length > 0 && (
          <>
            <Text style={[styles.doneLabel, { color: t.textFaint }]}>Concluídas · {done.length}</Text>
            {done.map((task, i) => <TaskRow key={task.id} task={task} last={i === done.length - 1} />)}
          </>
        )}
      </Card>

      {data.lists.length > 0 && (
        <Card>
          <SectionHeader title="Listas" count={data.lists.reduce((n, l) => n + l.open_count, 0)} right={<Pressable onPress={() => router.navigate('/lists')} hitSlop={8}><Text style={{ color: t.accent, fontWeight: '600', fontSize: 13 }}>Ver todas</Text></Pressable>} />
          <View style={styles.lists}>
            {data.lists.map((l) => {
              const inbox = l.system_key === 'inbox';
              const p = pill(l.name, l.color, scheme);
              return (
                <Pressable key={l.id} onPress={() => router.push(`/list/${l.id}`)} style={({ pressed }) => [styles.listTile, { backgroundColor: pressed ? t.chromeHover : t.surface }]}>
                  <View style={styles.listTop}>
                    {inbox ? <Icon name="inbox" size={13} color={t.accent} /> : <View style={[styles.listDot, { backgroundColor: p.fg }]} />}
                    <Text style={[styles.listName, { color: t.text }]} numberOfLines={1}>{l.name}</Text>
                  </View>
                  <View style={styles.listTop}>
                    <Text style={[styles.listCount, { color: t.text }]}>{l.open_count}</Text>
                    <Text style={{ color: t.textMuted, fontSize: 12 }}>{l.open_count === 1 ? 'pendente' : 'pendentes'}</Text>
                    {l.overdue_count > 0 ? <Text style={{ color: t.danger, fontSize: 12, fontWeight: '600', marginLeft: 'auto' }}>{l.overdue_count} atras.</Text> : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
        </Card>
      )}

      {data.events.length > 0 && (
        <Card>
          <SectionHeader title="Agenda" count={data.events.length} right={<Pressable onPress={() => router.push('/calendar')}><Text style={{ color: t.accent, fontWeight: '600', fontSize: 13 }}>Calendário</Text></Pressable>} />
          {data.events.map((e, i) => <EventRow key={e.id} ev={e} last={i === data.events.length - 1} />)}
        </Card>
      )}

      {data.habits.length > 0 && (
        <Card>
          <SectionHeader title="Hábitos" count={habitsLeft} />
          <View style={styles.habits}>
            {data.habits.map((h) => {
              const hd = !!h.done_today;
              return (
                <Pressable key={h.id} onLongPress={() => router.push(`/task/${h.id}`)} onPress={() => {
                  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
                  if (hd) applyLocal([remove('habit_logs', `hl_${h.id}_${day}`)]);
                  else if (isToday) setTaskDone(h.id, true);
                  else applyLocal([upsert('habit_logs', `hl_${h.id}_${day}`, { task_id: h.id, date: day, value: 1 })]);
                }} style={[styles.habit, { backgroundColor: hd ? t.success + '1F' : t.surface }]}>
                  <View style={[styles.habitCheck, { borderColor: hd ? t.success : t.textFaint, backgroundColor: hd ? t.success : 'transparent' }]}>
                    {hd ? <Icon name="check" size={11} color="#fff" weight="bold" /> : null}
                  </View>
                  <Text style={[styles.habitText, { color: t.text }]} numberOfLines={1}>{h.title}</Text>
                </Pressable>
              );
            })}
          </View>
        </Card>
      )}

      {data.reminders.length > 0 && (
        <Card>
          <SectionHeader title="Lembretes" count={data.reminders.length} />
          {data.reminders.map((r, i) => (
            <View key={r.id} style={[styles.reminder, i < data.reminders.length - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.divider }]}>
              <Checkbox done={false} priority={0} onToggle={() => completeReminder(r.id)} />
              <Text style={[styles.reminderText, { color: t.text }]} numberOfLines={2}>{r.title}</Text>
              <View style={styles.reminderTime}><Icon name="bell" size={11} color={t.textMuted} /><Text style={{ color: t.textMuted, fontSize: 13 }}>{timeOf(r.remind_at)}</Text></View>
            </View>
          ))}
        </Card>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 6, paddingBottom: 14 },
  chip: { paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999 },
  chipText: { fontSize: 13, fontWeight: '600' },
  calm: { fontSize: 14, paddingHorizontal: 8, paddingBottom: 14 },
  doneLabel: { fontSize: 12, fontWeight: '600', paddingHorizontal: 16, paddingTop: 10, paddingBottom: 2, textTransform: 'uppercase', letterSpacing: 0.4 },
  lists: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 12, paddingTop: 6 },
  listTile: { width: '48.5%', flexGrow: 1, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, gap: 4 },
  listTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  listDot: { width: 9, height: 9, borderRadius: 5 },
  listName: { fontSize: 14, fontWeight: '600', flexShrink: 1 },
  listCount: { fontSize: 20, fontWeight: '800' },
  habits: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 12, paddingTop: 6 },
  habit: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, height: 38, borderRadius: 19, maxWidth: '100%' },
  habitCheck: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  habitText: { fontSize: 14, fontWeight: '500', flexShrink: 1 },
  reminder: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  reminderText: { flex: 1, fontSize: 16 },
  reminderTime: { flexDirection: 'row', alignItems: 'center', gap: 4 },
});

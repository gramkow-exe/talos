// Próximos: the next 14 days as day sections (tasks by due date + events).
import { StyleSheet, Text, View } from 'react-native';
import { Card, Screen, SectionHeader } from '@/components/ui';
import { TaskRow } from '@/components/TaskRow';
import { EventRow } from '@/components/EventRow';
import { useQuery } from '@/lib/store';
import { addDaysYmd, eventsBetween, overdueTasks, tasksBetween, todayYmd, ymdOf } from '@/lib/queries';
import { sectionLabel } from '@/lib/dates';
import { useTheme } from '@/lib/theme';

const DAYS = 14;

export default function Upcoming() {
  const { t } = useTheme();
  const today = todayYmd();
  const end = addDaysYmd(today, DAYS);
  const data = useQuery(() => {
    const tasks = tasksBetween(today, end);
    const events = eventsBetween(today, end);
    const days = Array.from({ length: DAYS }, (_, i) => addDaysYmd(today, i)).map((d) => ({
      day: d,
      tasks: tasks.filter((x) => x.due_date === d),
      events: events.filter((e) => (e.all_day ? e.start_at.slice(0, 10) <= d && e.end_at.slice(0, 10) > d || e.start_at.slice(0, 10) === d : ymdOf(new Date(e.start_at)) === d)),
    }));
    return { days, overdue: overdueTasks(today).length };
  }, [today]);

  return (
    <Screen title="Próximos" subtitle={`próximos ${DAYS} dias`}>
      {data.overdue > 0 && <Text style={[styles.overdue, { color: t.chromeMuted }]}>{data.overdue} tarefa{data.overdue > 1 ? 's' : ''} atrasada{data.overdue > 1 ? 's' : ''} em Hoje</Text>}
      {data.days.map(({ day, tasks, events }, idx) => {
        const n = tasks.length + events.length;
        if (!n) {
          return (
            <View key={day} style={[styles.emptyDay, { backgroundColor: t.chromeHover }]}>
              <Text style={[styles.emptyLabel, { color: t.chromeMuted }]}>{sectionLabel(day)}</Text>
              <Text style={[styles.emptyHint, { color: t.chromeMuted }]}>livre</Text>
            </View>
          );
        }
        return (
          <Card key={day}>
            <SectionHeader title={sectionLabel(day)} count={n} accent={idx === 0} />
            {events.map((e, i) => <EventRow key={e.id} ev={e} last={i === events.length - 1 && !tasks.length} />)}
            {tasks.map((task, i) => <TaskRow key={task.id} task={task} last={i === tasks.length - 1} />)}
          </Card>
        );
      })}
    </Screen>
  );
}

const styles = StyleSheet.create({
  overdue: { fontSize: 13, paddingHorizontal: 8, paddingBottom: 10 },
  emptyDay: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderRadius: 16, paddingHorizontal: 16, height: 44, marginBottom: 8 },
  emptyLabel: { fontSize: 14, fontWeight: '600' },
  emptyHint: { fontSize: 13 },
});

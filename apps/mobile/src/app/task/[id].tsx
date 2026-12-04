// Task detail sheet: title, done, priority, due date/time, repeat, reminder, list, tags, subtasks, notes.
import { useEffect, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { fromYmd } from '@talos/ui';
import { Card, Chip, Empty, Pill } from '@/components/ui';
import { Checkbox, TaskRow, toggleWithHaptic } from '@/components/TaskRow';
import { DateField } from '@/components/DateField';
import { Icon, type IconName } from '@/components/Icon';
import { Prompt } from '@/components/Prompt';
import { useQuery } from '@/lib/store';
import { addDaysYmd, allTags, lists, subtasks, tagsFor, todayYmd } from '@/lib/queries';
import { createTag, createTask, deleteTask, getTask, setEntityTag, setTaskReminder, taskReminder, updateTask } from '@/lib/actions';
import { ymdLocal } from '@/lib/dates';
import { palette, priorityColor, useTheme } from '@/lib/theme';

const REPEATS: { label: string; rrule: string | null }[] = [
  { label: 'Não repete', rrule: null }, { label: 'Diário', rrule: 'FREQ=DAILY' }, { label: 'Dias úteis', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' },
  { label: 'Semanal', rrule: 'FREQ=WEEKLY' }, { label: 'Mensal', rrule: 'FREQ=MONTHLY' }, { label: 'Anual', rrule: 'FREQ=YEARLY' },
];
const PRIORITIES = [{ p: 0, label: 'Nenhuma' }, { p: 1, label: 'Baixa' }, { p: 2, label: 'Média' }, { p: 3, label: 'Alta' }];

function Field({ icon, color, label, children }: { icon: IconName; color?: string; label: string; children: React.ReactNode }) {
  const { t } = useTheme();
  return (
    <View style={styles.field}>
      <View style={styles.fieldHead}>
        <View style={[styles.fieldIcon, { backgroundColor: (color ?? t.textMuted) + '1F' }]}><Icon name={icon} size={13} color={color ?? t.textMuted} /></View>
        <Text style={[styles.fieldLabel, { color: t.textMuted }]}>{label}</Text>
      </View>
      {children}
    </View>
  );
}

export default function TaskDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTheme();
  const insets = useSafeAreaInsets();
  const data = useQuery(() => {
    const task = getTask(id);
    return { task, subs: task ? subtasks(id) : [], tags: task ? tagsFor('task', id) : [], allTags: allTags(), lists: lists(), reminder: task ? taskReminder(id) : null };
  }, [id]);
  const task = data.task;
  const [title, setTitle] = useState(task?.title ?? '');
  const [desc, setDesc] = useState(task?.description ?? '');
  const [newSub, setNewSub] = useState('');
  const [tagPrompt, setTagPrompt] = useState(false);
  const saved = useRef({ title: task?.title, desc: task?.description });
  useEffect(() => {
    // Remote edits update the fields unless the user is typing something different.
    if (task && task.title !== saved.current.title && title === saved.current.title) { setTitle(task.title); saved.current.title = task.title; }
    if (task && task.description !== saved.current.desc && desc === saved.current.desc) { setDesc(task.description); saved.current.desc = task.description; }
  }, [task?.title, task?.description]);

  if (!task || task.deleted_at) return <View style={{ flex: 1, backgroundColor: t.card }}><Empty icon="list" title="Tarefa não encontrada" text="Ela pode ter sido excluída em outro aparelho." /></View>;

  const commitTitle = () => { const v = title.trim(); if (v && v !== task.title) { saved.current.title = v; updateTask(id, { title: v }); } };
  const commitDesc = () => { if (desc !== task.description) { saved.current.desc = desc; updateTask(id, { description: desc }); } };
  const done = task.status === 'done';
  const today = todayYmd();
  const due = task.due_date ? fromYmd(task.due_date) : null;
  const dueTime = task.due_time ? (() => { const d = due ? new Date(due) : new Date(); const [h, m] = task.due_time!.split(':').map(Number); d.setHours(h, m, 0, 0); return d; })() : null;
  const setDue = (ymd: string | null) => { Haptics.selectionAsync().catch(() => {}); updateTask(id, { due_date: ymd, ...(ymd ? {} : { due_time: null, rrule: null }) }); };
  const reminderAt = data.reminder ? new Date(data.reminder.remind_at) : null;
  const defaultReminder = () => { const d = dueTime ? new Date(dueTime) : due ? new Date(due) : new Date(Date.now() + 3600_000); if (!dueTime && due) d.setHours(9, 0, 0, 0); return d; };
  const list = data.lists.find((l) => l.id === task.list_id);

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.card }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.topBar, { borderBottomColor: t.divider }]}>
        <Pressable onPress={() => Alert.alert('Excluir tarefa?', task.title, [{ text: 'Cancelar', style: 'cancel' }, { text: 'Excluir', style: 'destructive', onPress: () => { deleteTask(id); router.back(); } }])} hitSlop={8}>
          <Icon name="trash" size={19} color={t.danger} />
        </Pressable>
        <View style={{ flex: 1, alignItems: 'center' }}>{list ? <Pill label={list.name} color={list.color} icon={list.system_key === 'inbox' ? 'inbox' : undefined} /> : null}</View>
        <Pressable onPress={() => { commitTitle(); commitDesc(); router.back(); }} hitSlop={8}><Text style={{ color: t.accent, fontSize: 17, fontWeight: '700' }}>OK</Text></Pressable>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: insets.bottom + 40 }}>
        <View style={styles.titleRow}>
          <View style={{ paddingTop: 6 }}><Checkbox done={done} priority={task.priority} size={26} onToggle={() => toggleWithHaptic(id, !done)} /></View>
          <TextInput value={title} onChangeText={setTitle} onBlur={commitTitle} onSubmitEditing={commitTitle} multiline blurOnSubmit submitBehavior="blurAndSubmit"
            placeholder="Título" placeholderTextColor={t.textFaint} style={[styles.title, { color: done ? t.textFaint : t.text }, done && { textDecorationLine: 'line-through' }]} />
        </View>
        {task.parent_id ? (
          <Pressable onPress={() => router.replace(`/task/${task.parent_id}`)} style={styles.parentLink}><Icon name="subtask" size={12} color={t.textMuted} /><Text style={{ color: t.textMuted, fontSize: 13 }}>Subtarefa · abrir tarefa principal</Text></Pressable>
        ) : null}

        <View style={[styles.sep, { backgroundColor: t.divider }]} />

        <Field icon="calendar" color={t.accent} label="Data">
          <View style={styles.chips}>
            <Chip label="Hoje" active={task.due_date === today} onPress={() => setDue(today)} />
            <Chip label="Amanhã" active={task.due_date === addDaysYmd(today, 1)} onPress={() => setDue(addDaysYmd(today, 1))} />
            <Chip label="Próx. semana" active={task.due_date === addDaysYmd(today, 7)} onPress={() => setDue(addDaysYmd(today, 7))} />
            {task.due_date ? <Chip label="Sem data" icon="close" onPress={() => setDue(null)} /> : null}
          </View>
          <View style={styles.pickers}>
            <DateField mode="date" value={due ?? new Date()} onChange={(d) => setDue(ymdLocal(d))} />
            {task.due_date ? (dueTime
              ? <><DateField mode="time" value={dueTime} onChange={(d) => updateTask(id, { due_time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` })} />
                  <Pressable onPress={() => updateTask(id, { due_time: null })} hitSlop={8}><Icon name="close" size={14} color={t.textFaint} /></Pressable></>
              : <Chip label="Adicionar horário" icon="clock" onPress={() => updateTask(id, { due_time: '09:00' })} />) : null}
          </View>
        </Field>

        {task.due_date ? (
          <Field icon="repeat" color={palette.purple} label="Repetir">
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
              {REPEATS.map((r) => <Chip key={r.label} label={r.label} active={(task.rrule ?? null) === r.rrule} color={palette.purple} onPress={() => { Haptics.selectionAsync().catch(() => {}); updateTask(id, { rrule: r.rrule }); }} />)}
            </ScrollView>
          </Field>
        ) : null}

        <Field icon="bell" color={palette.yellow} label="Lembrete">
          <View style={styles.pickers}>
            <Switch value={!!reminderAt} trackColor={{ true: t.accent }} onValueChange={(on) => setTaskReminder(id, on ? defaultReminder() : null)} />
            {reminderAt ? <>
              <DateField mode="date" value={reminderAt} onChange={(d) => { const n = new Date(reminderAt); n.setFullYear(d.getFullYear(), d.getMonth(), d.getDate()); setTaskReminder(id, n); }} />
              <DateField mode="time" value={reminderAt} onChange={(d) => { const n = new Date(reminderAt); n.setHours(d.getHours(), d.getMinutes(), 0, 0); setTaskReminder(id, n); }} />
            </> : <Text style={{ color: t.textFaint, fontSize: 14 }}>Notifica neste iPhone mesmo com o Mac desligado</Text>}
          </View>
        </Field>

        <Field icon="flag" color={priorityColor(task.priority, t)} label="Prioridade">
          <View style={styles.chips}>
            {PRIORITIES.map((p) => <Chip key={p.p} label={p.label} active={task.priority === p.p} color={p.p ? priorityColor(p.p, t) : t.textMuted} icon={p.p ? 'flag' : undefined}
              onPress={() => { Haptics.selectionAsync().catch(() => {}); updateTask(id, { priority: p.p }); }} />)}
          </View>
        </Field>

        <Field icon="inbox" label="Lista">
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
            {data.lists.map((l) => <Chip key={l.id} label={l.name} active={l.id === task.list_id} onPress={() => updateTask(id, { list_id: l.id })} />)}
          </ScrollView>
        </Field>

        <Field icon="tag" color={palette.teal} label="Etiquetas">
          <View style={styles.chips}>
            {data.allTags.map((g) => {
              const on = data.tags.some((x) => x.id === g.id);
              return on ? <Pressable key={g.id} onPress={() => setEntityTag('task', id, g.id, false)}><Pill label={`#${g.name}`} color={g.color} style={{ height: 30, paddingHorizontal: 11 }} textStyle={{ fontSize: 13 }} /></Pressable>
                : <Chip key={g.id} label={`#${g.name}`} onPress={() => setEntityTag('task', id, g.id, true)} />;
            })}
            <Chip label="Nova" icon="plus" onPress={() => setTagPrompt(true)} />
          </View>
        </Field>

        <View style={[styles.sep, { backgroundColor: t.divider }]} />
        <Text style={[styles.blockTitle, { color: t.text }]}>Subtarefas {data.subs.length ? <Text style={{ color: t.textFaint }}>{data.subs.filter((s) => s.status === 'done').length}/{data.subs.length}</Text> : null}</Text>
        <Card padded={false} style={{ marginHorizontal: 0, marginBottom: 0 }}>
          {data.subs.map((s) => <TaskRow key={s.id} task={s} showList={false} />)}
        </Card>
        <View style={[styles.addSub, { backgroundColor: t.surface }]}>
          <Icon name="plus" size={14} color={t.textMuted} />
          <TextInput value={newSub} onChangeText={setNewSub} placeholder="Adicionar subtarefa" placeholderTextColor={t.textFaint} returnKeyType="done" blurOnSubmit={false}
            onSubmitEditing={() => { if (newSub.trim()) { createTask({ title: newSub, listId: task.list_id, parentId: id }); setNewSub(''); } }}
            style={{ flex: 1, fontSize: 15, color: t.text }} />
        </View>

        <Text style={[styles.blockTitle, { color: t.text }]}>Notas</Text>
        <TextInput value={desc} onChangeText={setDesc} onBlur={commitDesc} multiline placeholder="Detalhes, links, contexto…" placeholderTextColor={t.textFaint}
          style={[styles.desc, { color: t.text, backgroundColor: t.surface }]} textAlignVertical="top" />
        {task.note_id ? <Pressable onPress={() => router.push(`/note/${task.note_id}`)} style={styles.parentLink}><Icon name="note" size={12} color={t.accent} /><Text style={{ color: t.accent, fontSize: 14, fontWeight: '600' }}>Abrir nota de origem</Text></Pressable> : null}
      </ScrollView>
      <Prompt visible={tagPrompt} title="Nova etiqueta" placeholder="ex.: trabalho" onCancel={() => setTagPrompt(false)}
        onSubmit={(name) => { setTagPrompt(false); const tid = createTag(name.replace(/^#/, '')); setEntityTag('task', id, tid, true); }} />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  topBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, paddingTop: 16, paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  titleRow: { flexDirection: 'row', gap: 12, paddingHorizontal: 18, paddingTop: 16 },
  title: { flex: 1, fontSize: 24, fontWeight: '700', letterSpacing: -0.4, paddingTop: 0 },
  parentLink: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 18, paddingTop: 10 },
  sep: { height: StyleSheet.hairlineWidth, marginVertical: 14, marginHorizontal: 18 },
  field: { paddingHorizontal: 18, paddingBottom: 16, gap: 8 },
  fieldHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  fieldIcon: { width: 22, height: 22, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  fieldLabel: { fontSize: 13, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.4 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  pickers: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  blockTitle: { fontSize: 17, fontWeight: '700', paddingHorizontal: 18, paddingTop: 6, paddingBottom: 6 },
  addSub: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 18, marginTop: 6, marginBottom: 14, paddingHorizontal: 12, height: 42, borderRadius: 12 },
  desc: { marginHorizontal: 18, borderRadius: 14, padding: 14, minHeight: 110, fontSize: 15, lineHeight: 21 },
});

// List detail: tasks with subtasks, inline add (natural-language dates), show/hide completed.
import { useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TaskRow } from '@/components/TaskRow';
import { Empty } from '@/components/ui';
import { Icon } from '@/components/Icon';
import { Prompt } from '@/components/Prompt';
import { useQuery } from '@/lib/store';
import { listTasks, subtasks, type Task } from '@/lib/queries';
import { one } from '@/lib/db';
import { captureTask, deleteList, inboxId, renameList } from '@/lib/actions';
import { parseCapture } from '@/lib/nl';
import { useTheme } from '@/lib/theme';
import { dayLabel } from '@talos/ui';

export default function ListDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTheme();
  const insets = useSafeAreaInsets();
  const [showDone, setShowDone] = useState(false);
  const [text, setText] = useState('');
  const [renaming, setRenaming] = useState(false);
  const data = useQuery(() => {
    const list = one<any>('SELECT * FROM lists WHERE id = ?', id);
    const tasks = listTasks(id, showDone);
    const withSubs: { task: Task; depth: number }[] = [];
    const walk = (ts: Task[], depth: number) => {
      for (const x of ts) {
        withSubs.push({ task: x, depth });
        if (x.sub_total && depth < 3) walk(subtasks(x.id).filter((s) => showDone || s.status === 'todo'), depth + 1);
      }
    };
    walk(tasks, 0);
    return { list, rows: withSubs };
  }, [id, showDone]);
  const parsed = text.trim() ? parseCapture(text) : null;
  const isInbox = data.list?.system_key === 'inbox' || id === inboxId();

  const add = () => {
    if (!parsed?.title) return;
    captureTask(parsed.title, parsed.due, { listId: id });
    setText('');
  };
  const menu = () => {
    if (isInbox) return;
    Alert.alert(data.list?.name ?? 'Lista', undefined, [
      { text: 'Renomear', onPress: () => setRenaming(true) },
      { text: 'Excluir lista', style: 'destructive', onPress: () => Alert.alert('Excluir lista?', 'As tarefas vão para o Inbox.', [{ text: 'Cancelar', style: 'cancel' }, { text: 'Excluir', style: 'destructive', onPress: () => { deleteList(id); router.back(); } }]) },
      { text: 'Cancelar', style: 'cancel' },
    ]);
  };

  return (
    <>
      <Stack.Screen options={{
        title: data.list?.name ?? 'Lista',
        headerRight: () => (
          <View style={{ flexDirection: 'row', gap: 4, alignItems: 'center', paddingHorizontal: 6 }}>
            <Pressable onPress={() => setShowDone((v) => !v)} hitSlop={6} style={{ paddingHorizontal: 10, paddingVertical: 6 }}><Text style={{ color: t.accent, fontSize: 15, fontWeight: '600' }}>{showDone ? 'Ocultar feitas' : 'Mostrar feitas'}</Text></Pressable>
            {!isInbox ? <Pressable onPress={menu} hitSlop={6} style={{ paddingHorizontal: 8, paddingVertical: 6 }}><Icon name="ellipsis" size={22} color={t.accent} /></Pressable> : null}
          </View>
        ),
      }} />
      <ScrollView style={{ flex: 1, backgroundColor: t.card }} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: insets.bottom + 40 }}>
        <View style={[styles.add, { backgroundColor: t.surface }]}>
          <Icon name="plus" size={16} color={t.accent} />
          <TextInput value={text} onChangeText={setText} onSubmitEditing={add} placeholder="Adicionar tarefa (ex.: Ligar contador amanhã 9h)" placeholderTextColor={t.textFaint}
            style={[styles.input, { color: t.text }]} returnKeyType="done" blurOnSubmit={false} />
        </View>
        {parsed?.due ? (
          <View style={styles.hint}><Icon name="calendar" size={12} color={t.accent} /><Text style={{ color: t.accent, fontSize: 13, fontWeight: '600' }}>{dayLabel(parsed.due.date)}{parsed.due.time ? ` às ${parsed.due.time} · lembrete` : ''}</Text></View>
        ) : null}
        {data.rows.length === 0 ? <Empty icon="list" title="Nenhuma tarefa" text="Adicione a primeira acima." /> : null}
        {data.rows.map(({ task, depth }, i) => <TaskRow key={task.id} task={task} indent={depth} showDate showList={false} last={i === data.rows.length - 1} />)}
      </ScrollView>
      <Prompt visible={renaming} title="Renomear lista" initial={data.list?.name ?? ''} confirm="Salvar" onCancel={() => setRenaming(false)} onSubmit={(n) => { setRenaming(false); renameList(id, n); }} />
    </>
  );
}

const styles = StyleSheet.create({
  add: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 14, marginTop: 8, marginBottom: 6, paddingHorizontal: 14, height: 46, borderRadius: 14 },
  input: { flex: 1, fontSize: 16 },
  hint: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 18, paddingBottom: 6 },
});

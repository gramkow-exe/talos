import { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { NoteEditor } from '@/components/NoteEditor';
import { Empty } from '@/components/ui';
import { Icon } from '@/components/Icon';
import { useQuery } from '@/lib/store';
import { blocks, note } from '@/lib/queries';
import { deleteNote, updateNote } from '@/lib/actions';
import { insertAfter, type B } from '@/lib/blocks';
import { useTheme } from '@/lib/theme';
import { one } from '@/lib/db';

export default function NoteScreen() {
  const { id, new: isNew } = useLocalSearchParams<{ id: string; new?: string }>();
  const { t } = useTheme();
  const data = useQuery(() => ({ note: note(id), blocks: blocks(id) as B[], folder: null as any }), [id]);
  const folder = useQuery(() => (data.note?.folder_id ? one<any>('SELECT name FROM folders WHERE id = ?', data.note.folder_id) : null), [data.note?.folder_id]);
  const [title, setTitle] = useState(data.note?.title ?? '');
  const saved = useRef(data.note?.title ?? '');
  useEffect(() => { if (data.note && data.note.title !== saved.current && title === saved.current) { setTitle(data.note.title); saved.current = data.note.title; } }, [data.note?.title]);
  useEffect(() => { if (data.note && data.blocks.length === 0) insertAfter(id, null, 'paragraph'); }, [id, data.blocks.length === 0]);

  if (!data.note || data.note.deleted_at) return <View style={{ flex: 1, backgroundColor: t.card }}><Empty icon="note" title="Nota não encontrada" /></View>;
  const commitTitle = () => { if (title !== data.note!.title) { saved.current = title; updateNote(id, { title }); } };
  const menu = () => Alert.alert(data.note!.title || 'Nota', undefined, [
    { text: data.note!.pinned ? 'Desafixar' : 'Fixar', onPress: () => updateNote(id, { pinned: data.note!.pinned ? 0 : 1 }) },
    { text: 'Arquivar', onPress: () => { updateNote(id, { archived: 1 }); router.back(); } },
    { text: 'Excluir', style: 'destructive', onPress: () => Alert.alert('Excluir nota?', 'Ela some de todos os aparelhos.', [{ text: 'Cancelar', style: 'cancel' }, { text: 'Excluir', style: 'destructive', onPress: () => { deleteNote(id); router.back(); } }]) },
    { text: 'Cancelar', style: 'cancel' },
  ]);

  return (
    <>
      <Stack.Screen options={{ title: '', headerRight: () => <Pressable onPress={menu} hitSlop={6} style={{ paddingHorizontal: 10, paddingVertical: 6 }}><Icon name="ellipsis" size={22} color={t.accent} /></Pressable> }} />
      <NoteEditor noteId={id} blocks={data.blocks} header={
        <View style={styles.head}>
          {folder ? <View style={styles.folder}><Icon name="folder" size={12} color={t.textMuted} /><Text style={{ color: t.textMuted, fontSize: 13, fontWeight: '600' }}>{folder.name}</Text></View> : null}
          <TextInput value={title} onChangeText={setTitle} onBlur={commitTitle} onSubmitEditing={commitTitle} placeholder="Sem título" placeholderTextColor={t.textFaint}
            autoFocus={isNew === '1'} multiline blurOnSubmit submitBehavior="blurAndSubmit" style={[styles.title, { color: t.text }]} />
        </View>
      } />
    </>
  );
}

const styles = StyleSheet.create({
  head: { paddingHorizontal: 18, paddingTop: 4, paddingBottom: 8, gap: 6 },
  folder: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  title: { fontSize: 30, fontWeight: '800', letterSpacing: -0.6 },
});

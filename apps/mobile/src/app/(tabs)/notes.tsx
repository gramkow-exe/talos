// Notas: folder tree + notes list with search.
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { Card, Empty, HeaderButton, Pill, Screen, SectionHeader } from '@/components/ui';
import { Icon } from '@/components/Icon';
import { Prompt } from '@/components/Prompt';
import { useQuery } from '@/lib/store';
import { folders, notes } from '@/lib/queries';
import { createFolder, createNote } from '@/lib/actions';
import { dayLabel } from '@talos/ui';
import { ymdLocal } from '@/lib/dates';
import { decodeHlc } from '@talos/core';
import { useTheme } from '@/lib/theme';

export default function Notes() {
  const { t } = useTheme();
  const [q, setQ] = useState('');
  const [folder, setFolder] = useState<string | null | undefined>(undefined);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [newFolder, setNewFolder] = useState(false);
  const fs = useQuery(() => folders());
  const list = useQuery(() => notes({ folderId: q ? undefined : folder, q: q.trim() || undefined }), [folder, q]);
  const counts = useQuery(() => {
    const m: Record<string, number> = {};
    for (const n of notes()) if (n.folder_id) m[n.folder_id] = (m[n.folder_id] ?? 0) + 1;
    return m;
  });

  const tree = useMemo(() => {
    const kids = new Map<string | null, any[]>();
    for (const f of fs) { const k = f.parent_id ?? null; kids.set(k, [...(kids.get(k) ?? []), f]); }
    const out: { f: any; depth: number; hasKids: boolean }[] = [];
    const walk = (p: string | null, depth: number) => {
      for (const f of kids.get(p) ?? []) {
        const hasKids = (kids.get(f.id) ?? []).length > 0;
        out.push({ f, depth, hasKids });
        if (hasKids && open[f.id]) walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [fs, open]);

  const newNote = () => { const id = createNote({ folderId: folder ?? null }); router.push(`/note/${id}?new=1`); };
  const updated = (n: any) => { try { return dayLabel(ymdLocal(new Date(decodeHlc(n.updated_at).ms))); } catch { return ''; } };

  return (
    <Screen title="Notas" right={<HeaderButton icon="plus" label="Nova nota" onPress={newNote} />}
      header={
        <View style={[styles.search, { backgroundColor: t.chromeHover }]}>
          <Icon name="search" size={15} color={t.chromeMuted} />
          <TextInput value={q} onChangeText={setQ} placeholder="Buscar nas notas" placeholderTextColor={t.chromeMuted} style={[styles.searchInput, { color: t.chromeText }]} clearButtonMode="while-editing" />
        </View>
      }>
      {!q && (
        <Card>
          <SectionHeader title="Pastas" right={<Pressable onPress={() => setNewFolder(true)} hitSlop={8}><Icon name="plus" size={16} color={t.accent} /></Pressable>} />
          <FolderRow label="Todas as notas" icon="doc" active={folder === undefined} onPress={() => setFolder(undefined)} />
          <FolderRow label="Sem pasta" icon="folderOpen" active={folder === null} onPress={() => setFolder(null)} />
          {tree.map(({ f, depth, hasKids }) => (
            <FolderRow key={f.id} label={f.name} icon="folder" depth={depth} count={counts[f.id]} active={folder === f.id} color={f.color}
              expanded={hasKids ? !!open[f.id] : undefined} onToggle={() => setOpen((o) => ({ ...o, [f.id]: !o[f.id] }))} onPress={() => setFolder(f.id)} />
          ))}
        </Card>
      )}
      <Card>
        <SectionHeader title={q ? 'Resultados' : folder === undefined ? 'Recentes' : folder === null ? 'Sem pasta' : fs.find((f) => f.id === folder)?.name ?? 'Notas'} count={list.length} />
        {list.length === 0 ? <Empty icon="note" title={q ? 'Nada encontrado' : 'Nenhuma nota'} text={q ? undefined : 'Toque em + para criar.'} /> : null}
        {list.map((n, i) => (
          <Pressable key={n.id} onPress={() => router.push(`/note/${n.id}`)} style={({ pressed }) => [styles.note, { backgroundColor: pressed ? t.surface : t.card }]}>
            <View style={[styles.noteBody, i < list.length - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.divider }]}>
              <View style={styles.noteTop}>
                {n.pinned ? <Icon name="pin" size={11} color={t.accent} /> : null}
                <Text style={[styles.noteTitle, { color: t.text }]} numberOfLines={1}>{n.icon ? `${n.icon} ` : ''}{n.title || 'Sem título'}</Text>
                <Text style={[styles.noteDate, { color: t.textFaint }]}>{updated(n)}</Text>
              </View>
              {n.preview ? <Text style={[styles.preview, { color: t.textMuted }]} numberOfLines={2}>{String(n.preview).replace(/[*_`#>\[\]]/g, '')}</Text> : null}
              {n.folder_name && folder === undefined ? <Pill label={n.folder_name} icon="folder" style={{ alignSelf: 'flex-start', marginTop: 4 }} /> : null}
            </View>
          </Pressable>
        ))}
      </Card>
      <Prompt visible={newFolder} title="Nova pasta" placeholder="Nome da pasta" onCancel={() => setNewFolder(false)} onSubmit={(name) => { setNewFolder(false); setFolder(createFolder(name, typeof folder === 'string' ? folder : null)); }} />
    </Screen>
  );
}

function FolderRow({ label, icon, depth = 0, count, active, onPress, expanded, onToggle, color }: {
  label: string; icon: 'folder' | 'folderOpen' | 'doc'; depth?: number; count?: number; active?: boolean; onPress: () => void; expanded?: boolean; onToggle?: () => void; color?: string | null;
}) {
  const { t } = useTheme();
  return (
    <Pressable onPress={onPress} style={[styles.folder, { paddingLeft: 12 + depth * 18, backgroundColor: active ? t.accentSoft : 'transparent' }]}>
      <Pressable onPress={onToggle} hitSlop={8} style={{ width: 16, alignItems: 'center', opacity: expanded === undefined ? 0 : 1 }} disabled={expanded === undefined}>
        <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={11} color={t.textMuted} />
      </Pressable>
      <Icon name={icon} size={15} color={active ? t.accent : color && color.startsWith('#') ? color : t.textMuted} />
      <Text style={[styles.folderText, { color: active ? t.accent : t.text, fontWeight: active ? '700' : '500' }]} numberOfLines={1}>{label}</Text>
      {count ? <Text style={{ color: t.textFaint, fontSize: 13 }}>{count}</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 4, marginBottom: 12, paddingHorizontal: 12, height: 40, borderRadius: 12 },
  searchInput: { flex: 1, fontSize: 16 },
  folder: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingRight: 16, height: 40, marginHorizontal: 6, borderRadius: 10 },
  folderText: { flex: 1, fontSize: 15 },
  note: { paddingLeft: 16 },
  noteBody: { paddingVertical: 12, paddingRight: 16, gap: 3 },
  noteTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  noteTitle: { flex: 1, fontSize: 16, fontWeight: '600' },
  noteDate: { fontSize: 12 },
  preview: { fontSize: 14, lineHeight: 19 },
});

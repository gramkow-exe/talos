// Notas: "Notas | Áudios" switch, folder tree + list with search. Audio items are notes with kind 'audio'
// (named, in folders, with the Mac's transcript).
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { Card, Empty, HeaderButton, Pill, Screen, SectionHeader } from '@/components/ui';
import { Icon } from '@/components/Icon';
import { Prompt } from '@/components/Prompt';
import { useQuery } from '@/lib/store';
import { audioQueue, audioStage, folders, notes, summaryTopics as firstTopics } from '@/lib/queries';
import { createFolder, createNote } from '@/lib/actions';
import { dayLabel } from '@talos/ui';
import { ymdLocal } from '@/lib/dates';
import { decodeHlc } from '@talos/core';
import { useTheme } from '@/lib/theme';

let lastKind: 'notes' | 'audio' = 'notes';
const fmtDur = (ms: number) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

export default function Notes() {
  const { t } = useTheme();
  const [q, setQ] = useState('');
  const [folder, setFolder] = useState<string | null | undefined>(undefined);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [newFolder, setNewFolder] = useState(false);
  const [kind, setKind] = useState<'notes' | 'audio'>(lastKind);
  const switchKind = (k: 'notes' | 'audio') => { lastKind = k; setKind(k); };
  const fs = useQuery(() => folders());
  const list = useQuery(() => notes({ folderId: q ? undefined : folder, q: q.trim() || undefined, kind }), [folder, q, kind]);
  const queue = useQuery(() => (kind === 'audio' ? audioQueue() : 0), [kind]);
  const counts = useQuery(() => {
    const m: Record<string, number> = {};
    for (const n of notes({ kind, includeDaily: true })) if (n.folder_id) m[n.folder_id] = (m[n.folder_id] ?? 0) + 1;
    return m;
  }, [kind]);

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

  const newNote = () => { if (kind === 'audio') { router.push(folder ? `/capture?record=note&folder=${folder}` : '/capture?record=note'); return; } const id = createNote({ folderId: folder ?? null }); router.push(`/note/${id}?new=1`); };
  const updated = (n: any) => { try { return dayLabel(ymdLocal(new Date(decodeHlc(n.updated_at).ms))); } catch { return ''; } };

  return (
    <Screen title={kind === 'audio' ? 'Áudios' : 'Notas'} right={<HeaderButton icon={kind === 'audio' ? 'mic' : 'plus'} label={kind === 'audio' ? 'Gravar áudio' : 'Nova nota'} onPress={newNote} />}
      header={<>
        <View style={[styles.seg, { backgroundColor: t.chromeHover }]}>
          {(['notes', 'audio'] as const).map((k) => (
            <Pressable key={k} onPress={() => switchKind(k)} style={[styles.segBtn, kind === k && { backgroundColor: t.card }]}>
              <Icon name={k === 'audio' ? 'waveform' : 'note'} size={13} color={kind === k ? t.text : t.chromeMuted} />
              <Text style={{ color: kind === k ? t.text : t.chromeMuted, fontWeight: '600', fontSize: 14 }}>{k === 'audio' ? 'Áudios' : 'Notas'}</Text>
            </Pressable>
          ))}
        </View>
        <View style={[styles.search, { backgroundColor: t.chromeHover }]}>
          <Icon name="search" size={15} color={t.chromeMuted} />
          <TextInput value={q} onChangeText={setQ} placeholder={kind === 'audio' ? 'Buscar nos áudios (nome ou transcrição)' : 'Buscar nas notas'} placeholderTextColor={t.chromeMuted} style={[styles.searchInput, { color: t.chromeText }]} clearButtonMode="while-editing" />
        </View>
        {kind === 'audio' && (
          <Pressable onPress={() => router.push('/automation/builtin:audio-summary')} style={[styles.auto, { backgroundColor: t.chromeHover }]}>
            <Icon name="sparkles" size={14} color={t.accent} />
            <Text style={{ color: t.chromeText, fontSize: 13, fontWeight: '600', flex: 1 }} numberOfLines={1}>
              {queue ? `${queue} áudio${queue > 1 ? 's' : ''} na fila do Mac` : 'Transcrição e resumo automáticos'}
            </Text>
            <Text style={{ color: t.chromeMuted, fontSize: 12 }}>{queue ? 'processa ao sincronizar' : 'pelo Mac'}</Text>
            <Icon name="chevronRight" size={11} color={t.chromeMuted} />
          </Pressable>
        )}
      </>}>
      {!q && (
        <Card>
          <SectionHeader title="Pastas" right={<Pressable onPress={() => setNewFolder(true)} hitSlop={8}><Icon name="plus" size={16} color={t.accent} /></Pressable>} />
          <FolderRow label={kind === 'audio' ? 'Todos os áudios' : 'Todas as notas'} icon="doc" active={folder === undefined} onPress={() => setFolder(undefined)} />
          <FolderRow label="Sem pasta" icon="folderOpen" active={folder === null} onPress={() => setFolder(null)} />
          {tree.map(({ f, depth, hasKids }) => (
            <FolderRow key={f.id} label={f.name} icon="folder" depth={depth} count={counts[f.id]} active={folder === f.id} color={f.color}
              expanded={hasKids ? !!open[f.id] : undefined} onToggle={() => setOpen((o) => ({ ...o, [f.id]: !o[f.id] }))} onPress={() => setFolder(f.id)} />
          ))}
        </Card>
      )}
      <Card>
        <SectionHeader title={q ? 'Resultados' : folder === undefined ? 'Recentes' : folder === null ? 'Sem pasta' : fs.find((f) => f.id === folder)?.name ?? 'Notas'} count={list.length} />
        {list.length === 0 ? <Empty icon={kind === 'audio' ? 'waveform' : 'note'} title={q ? 'Nada encontrado' : kind === 'audio' ? 'Nenhum áudio' : 'Nenhuma nota'} text={q ? undefined : kind === 'audio' ? 'Toque no microfone para gravar.' : 'Toque em + para criar.'} /> : null}
        {list.map((n, i) => (
          <Pressable key={n.id} onPress={() => router.push(`/note/${n.id}`)} style={({ pressed }) => [styles.note, { backgroundColor: pressed ? t.surface : t.card }]}>
            <View style={[styles.noteBody, i < list.length - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.divider }]}>
              <View style={styles.noteTop}>
                {n.pinned ? <Icon name="pin" size={11} color={t.accent} /> : null}
                {n.kind === 'audio' ? <Icon name="waveform" size={13} color={t.accent} /> : null}
                <Text style={[styles.noteTitle, { color: t.text }]} numberOfLines={1}>{n.icon ? `${n.icon} ` : ''}{n.title || 'Sem título'}</Text>
                {n.audio_ms ? <Text style={[styles.noteDate, { color: t.textMuted }]}>{fmtDur(n.audio_ms)}</Text> : null}
                <Text style={[styles.noteDate, { color: t.textFaint }]}>{updated(n)}</Text>
              </View>
              {n.kind === 'audio' ? <AudioPreview n={n} /> : n.preview ? <Text style={[styles.preview, { color: t.textMuted }]} numberOfLines={2}>{String(n.preview).replace(/[*_`#>\[\]]/g, '')}</Text> : null}
              {n.folder_name && folder === undefined ? <Pill label={n.folder_name} icon="folder" style={{ alignSelf: 'flex-start', marginTop: 4 }} /> : null}
            </View>
          </Pressable>
        ))}
      </Card>
      <Prompt visible={newFolder} title="Nova pasta" placeholder="Nome da pasta" onCancel={() => setNewFolder(false)} onSubmit={(name) => { setNewFolder(false); setFolder(createFolder(name, typeof folder === 'string' ? folder : null)); }} />
    </Screen>
  );
}

function AudioPreview({ n }: { n: any }) {
  const { t } = useTheme();
  const stage = audioStage(n);
  const topics = n.audio_summary ? firstTopics(n.audio_summary) : [];
  if (topics.length) return (
    <View style={{ gap: 2, marginTop: 2 }}>
      {topics.slice(0, 2).map((x, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: 6 }}>
          <Text style={{ color: t.accent, fontSize: 14, lineHeight: 19 }}>•</Text>
          <Text style={[styles.preview, { color: t.textMuted, flex: 1 }]} numberOfLines={1}>{x}</Text>
        </View>
      ))}
      {topics.length > 2 ? <Text style={{ color: t.textFaint, fontSize: 12, marginLeft: 12 }}>+{topics.length - 2} tópico{topics.length > 3 ? 's' : ''}</Text> : null}
    </View>
  );
  return (
    <View style={{ gap: 3 }}>
      {n.audio_transcript ? <Text style={[styles.preview, { color: t.textMuted }]} numberOfLines={2}>{n.audio_transcript}</Text> : null}
      {stage ? (
        <View style={styles.stage}>
          <Icon name={stage.startsWith('Falha') || stage.includes('indisponível') ? 'warning' : stage.startsWith('Aguardando') ? 'cloudOff' : 'sparkles'} size={11} color={stage.startsWith('Falha') ? t.danger : t.textFaint} />
          <Text style={{ color: stage.startsWith('Falha') ? t.danger : t.textFaint, fontSize: 12.5 }} numberOfLines={1}>{stage}</Text>
        </View>
      ) : null}
    </View>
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
  seg: { flexDirection: 'row', marginHorizontal: 4, marginBottom: 10, padding: 3, borderRadius: 12, gap: 3 },
  segBtn: { flex: 1, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', height: 34, borderRadius: 9 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 4, marginBottom: 12, paddingHorizontal: 12, height: 40, borderRadius: 12 },
  searchInput: { flex: 1, fontSize: 16 },
  auto: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 4, marginTop: -4, marginBottom: 12, paddingHorizontal: 12, height: 36, borderRadius: 12 },
  stage: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  folder: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingRight: 16, height: 40, marginHorizontal: 6, borderRadius: 10 },
  folderText: { flex: 1, fontSize: 15 },
  note: { paddingLeft: 16 },
  noteBody: { paddingVertical: 12, paddingRight: 16, gap: 3 },
  noteTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  noteTitle: { flex: 1, fontSize: 16, fontWeight: '600' },
  noteDate: { fontSize: 12 },
  preview: { fontSize: 14, lineHeight: 19 },
});

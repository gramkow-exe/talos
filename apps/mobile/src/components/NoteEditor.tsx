// Native block editor: one TextInput per block. Enter splits, Backspace at the start merges (or turns a
// list item back into text), toolbar converts types and indents. Task blocks are bound to real tasks.
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, InputAccessoryView, Keyboard, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputInstance } from 'react-native';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { Checkbox, toggleWithHaptic } from './TaskRow';
import { Icon, type IconName } from './Icon';
import { useTheme } from '@/lib/theme';
import { convert, flatten, indent, insertAfter, LIST_TYPES, mergeInto, outdent, parseContent, removeBlock, setHeadingLevel, setText, split, TEXT_TYPES, type B } from '@/lib/blocks';
import { fileSource } from '@/lib/api';
import { localAttachmentUri } from '@/lib/uploads';
import { useQuery } from '@/lib/store';
import { attachment, audioStage, summaryTopics } from '@/lib/queries';
import { one } from '@/lib/db';

const ACCESSORY = 'talos-block-toolbar';
type Focus = { id: string; pos: number } | null;

export function NoteEditor({ noteId, blocks, readOnly, header }: { noteId: string; blocks: B[]; readOnly?: boolean; header?: React.ReactNode }) {
  const { t } = useTheme();
  const flat = flatten(blocks);
  const refs = useRef(new Map<string, TextInputInstance>());
  const texts = useRef(new Map<string, string>());
  const pending = useRef<Focus>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const focusedBlock = flat.find((x) => x.b.id === focused)?.b ?? null;

  const focusLater = useCallback((id: string, pos: number) => { pending.current = { id, pos }; }, []);
  useEffect(() => {
    const p = pending.current;
    if (!p) return;
    const r = refs.current.get(p.id);
    if (r) { pending.current = null; r.focus(); setTimeout(() => r.setSelection(p.pos, p.pos), 30); }
  });

  const prevTextBlock = (id: string) => {
    const i = flat.findIndex((x) => x.b.id === id);
    for (let j = i - 1; j >= 0; j--) if (TEXT_TYPES.has(flat[j].b.type) && flat[j].b.type !== 'code') return flat[j].b;
    return null;
  };
  const textOf = (b: B) => texts.current.get(b.id) ?? (b.type === 'task' && b.ref_id ? one<any>('SELECT title FROM tasks WHERE id = ?', b.ref_id)?.title ?? '' : String(parseContent(b).text ?? ''));

  const onEnter = (b: B, before: string, after: string) => {
    if (LIST_TYPES.has(b.type) && !before && !after) {
      // Enter on an empty list item: outdent, or turn it into plain text.
      if (b.parent_id) outdent(b); else convert(b, 'paragraph', '');
      focusLater(b.id, 0);
      return;
    }
    texts.current.set(b.id, before);
    const id = split(b, before, after);
    focusLater(id, 0);
  };
  const onBackspaceAtStart = (b: B, text: string) => {
    if (b.type !== 'paragraph') { convert(b, 'paragraph', text); focusLater(b.id, 0); return; }
    if (b.parent_id) { outdent(b); focusLater(b.id, 0); return; }
    const prev = prevTextBlock(b.id);
    if (!prev) return;
    const prevText = textOf(prev);
    texts.current.set(prev.id, prevText + text);
    texts.current.delete(b.id);
    mergeInto(prev, b, text, prevText);
    focusLater(prev.id, prevText.length);
  };

  const tool = (type: string) => {
    if (!focusedBlock) return;
    const text = textOf(focusedBlock);
    if (type === 'divider') {
      const did = insertAfter(noteId, focusedBlock, 'divider');
      const d = one<B>('SELECT * FROM blocks WHERE id = ?', did);
      focusLater(insertAfter(noteId, d, 'paragraph'), 0);
      return;
    }
    if (type === 'heading' && focusedBlock.type === 'heading') {
      const lvl = Number(parseContent(focusedBlock).level ?? 2);
      if (lvl >= 3) convert(focusedBlock, 'paragraph', text); else setHeadingLevel(focusedBlock, lvl + 1, text);
      return;
    }
    convert(focusedBlock, focusedBlock.type === type ? 'paragraph' : type, text);
    focusLater(focusedBlock.id, text.length);
  };

  const addAtEnd = () => {
    const last = flat[flat.length - 1]?.b;
    if (last && last.type === 'paragraph' && !textOf(last)) { refs.current.get(last.id)?.focus(); return; }
    focusLater(insertAfter(noteId, null, 'paragraph'), 0);
  };

  const toolbar = (
    <View style={[styles.toolbar, { backgroundColor: t.cardElevated, borderTopColor: t.border }]}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" contentContainerStyle={styles.toolbarInner}>
        {([['paragraph', 'textformat', 'Texto'], ['heading', 'heading', 'Título'], ['bullet', 'bullet', 'Lista'], ['numbered', 'numbered', 'Numerada'], ['task', 'checkbox', 'Tarefa'],
          ['quote', 'quote', 'Citação'], ['code', 'code', 'Código'], ['divider', 'divider', 'Divisor']] as [string, IconName, string][]).map(([type, icon, label]) => (
          <Pressable key={type} onPress={() => tool(type)} accessibilityLabel={label} style={[styles.toolBtn, focusedBlock?.type === type && { backgroundColor: t.accentSoft }]}>
            <Icon name={icon} size={17} color={focusedBlock?.type === type ? t.accent : t.text} />
          </Pressable>
        ))}
        <View style={[styles.toolSep, { backgroundColor: t.border }]} />
        <Pressable onPress={() => focusedBlock && outdent(focusedBlock)} style={styles.toolBtn} accessibilityLabel="Recuar"><Icon name="outdent" size={17} color={t.text} /></Pressable>
        <Pressable onPress={() => focusedBlock && indent(focusedBlock)} style={styles.toolBtn} accessibilityLabel="Avançar"><Icon name="indent" size={17} color={t.text} /></Pressable>
      </ScrollView>
      <Pressable onPress={() => Keyboard.dismiss()} style={[styles.toolBtn, { paddingHorizontal: 14 }]} accessibilityLabel="Fechar teclado"><Icon name="keyboard" size={18} color={t.accent} /></Pressable>
    </View>
  );

  return (
    <>
      <ScrollView style={{ flex: 1, backgroundColor: t.card }} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" automaticallyAdjustKeyboardInsets contentInsetAdjustmentBehavior="automatic">
        {header}
        <View style={{ paddingHorizontal: 18, paddingBottom: 8 }}>
          {flat.map(({ b, depth, num }) => (
            <BlockItem key={b.id} b={b} depth={depth} num={num} readOnly={readOnly}
              registerRef={(r) => { if (r) refs.current.set(b.id, r); else refs.current.delete(b.id); }}
              onText={(v) => texts.current.set(b.id, v)} onEnter={onEnter} onBackspaceAtStart={onBackspaceAtStart}
              onFocus={() => setFocused(b.id)} onDelete={() => removeBlock(b)} />
          ))}
        </View>
        {!readOnly && <Pressable onPress={addAtEnd} style={{ height: 220 }} accessibilityLabel="Adicionar bloco" />}
      </ScrollView>
      {!readOnly && (Platform.OS === 'ios'
        ? <InputAccessoryView nativeID={ACCESSORY}>{toolbar}</InputAccessoryView>
        : focused ? toolbar : null)}
    </>
  );
}

interface ItemProps {
  b: B; depth: number; num: number; readOnly?: boolean;
  registerRef: (r: TextInputInstance | null) => void; onText: (v: string) => void;
  onEnter: (b: B, before: string, after: string) => void; onBackspaceAtStart: (b: B, text: string) => void;
  onFocus: () => void; onDelete: () => void;
}

const BlockItem = memo(function BlockItem(p: ItemProps) {
  const { b } = p;
  const { t } = useTheme();
  const content = parseContent(b);
  const task = useQuery(() => (b.type === 'task' && b.ref_id ? one<any>('SELECT id, title, status, priority, due_date FROM tasks WHERE id = ?', b.ref_id) : null), [b.ref_id, b.type]);
  const source = b.type === 'task' ? (task?.title ?? String(content.text ?? '')) : String(content.text ?? '');
  const [text, setTextState] = useState(source);
  const focusedRef = useRef(false);
  const sel = useRef({ start: 0, end: 0 });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(source);

  // Remote/merge updates replace the text unless this block is being edited.
  useEffect(() => { if (!focusedRef.current && source !== latest.current) { latest.current = source; setTextState(source); p.onText(source); } }, [source]);

  const commit = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } if (latest.current !== source) setText(b, latest.current); };
  const change = (v: string) => {
    if (b.type !== 'code' && v.includes('\n')) {
      const i = v.indexOf('\n');
      const before = v.slice(0, i), after = v.slice(i + 1).replace(/\n/g, ' ');
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      latest.current = before; setTextState(before); p.onText(before);
      p.onEnter(b, before, after);
      return;
    }
    latest.current = v; setTextState(v); p.onText(v);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = null; setText(b, latest.current); }, 400);
  };

  const indentStyle = { marginLeft: p.depth * 22 };

  if (b.type === 'divider') {
    return <Pressable onLongPress={p.readOnly ? undefined : p.onDelete} style={[styles.divider, indentStyle]}><View style={{ height: StyleSheet.hairlineWidth * 2, backgroundColor: t.border }} /></Pressable>;
  }
  if (b.type === 'image') return <View style={indentStyle}><ImageBlock b={b} /></View>;
  if (b.type === 'audio') return <View style={indentStyle}><AudioBlock b={b} /></View>;
  if (b.type === 'file') {
    const att = b.ref_id ? attachment(b.ref_id) : null;
    return <View style={[styles.fileBox, indentStyle, { backgroundColor: t.surface }]}><Icon name="doc" size={16} color={t.textMuted} /><Text style={{ color: t.text, flex: 1 }} numberOfLines={1}>{att?.filename ?? content.name ?? 'Arquivo'}</Text></View>;
  }
  if (b.type === 'note_link' || b.type === 'event') {
    const target = b.ref_id;
    return (
      <Pressable onPress={() => target && router.push(b.type === 'event' ? `/event/${target}` : `/note/${target}`)} style={[styles.linkBox, indentStyle]}>
        <Icon name={b.type === 'event' ? 'calendar' : 'note'} size={14} color={t.accent} />
        <Text style={{ color: t.accent, fontSize: 16, fontWeight: '500' }}>{String(content.text ?? content.title ?? (b.type === 'event' ? 'Evento' : 'Nota'))}</Text>
      </Pressable>
    );
  }

  const level = Number(content.level ?? 1);
  const textStyle = [
    styles.text, { color: t.text },
    b.type === 'heading' && { fontSize: level === 1 ? 26 : level === 2 ? 21 : 18, fontWeight: '700' as const, lineHeight: level === 1 ? 32 : 27 },
    b.type === 'quote' && { color: t.textMuted, fontStyle: 'italic' as const },
    b.type === 'code' && { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 14, lineHeight: 20 },
    b.type === 'task' && task?.status === 'done' && { color: t.textFaint, textDecorationLine: 'line-through' as const },
  ];

  let marker: React.ReactNode = null;
  if (b.type === 'bullet') marker = <Text style={[styles.marker, { color: t.textMuted }]}>{['•', '◦', '▪'][p.depth % 3]}</Text>;
  else if (b.type === 'numbered') marker = <Text style={[styles.marker, styles.num, { color: t.textMuted }]}>{p.num}.</Text>;
  else if (b.type === 'task') {
    marker = (
      <View style={{ paddingTop: 3, paddingRight: 8 }}>
        <Checkbox size={20} done={task ? task.status === 'done' : !!content.checked} priority={task?.priority ?? 0}
          onToggle={() => { if (task) toggleWithHaptic(task.id, task.status !== 'done'); else setText(b, latest.current); }} />
      </View>
    );
  }

  return (
    <View style={[styles.blockRow, indentStyle, b.type === 'heading' && { paddingTop: 10 },
      b.type === 'quote' && { borderLeftWidth: 3, borderLeftColor: t.border, paddingLeft: 10 },
      b.type === 'code' && { backgroundColor: t.surface, borderRadius: 10, padding: 10, marginVertical: 4 },
      b.type === 'callout' && { backgroundColor: t.accentSoft, borderRadius: 10, padding: 10, marginVertical: 4 }]}>
      {marker}
      <TextInput
        ref={p.registerRef}
        value={text}
        editable={!p.readOnly}
        multiline
        scrollEnabled={false}
        onChangeText={change}
        onFocus={() => { focusedRef.current = true; p.onFocus(); }}
        onBlur={() => { focusedRef.current = false; commit(); }}
        onSelectionChange={(e) => { sel.current = e.nativeEvent.selection; }}
        onKeyPress={(e) => {
          if (e.nativeEvent.key === 'Backspace' && sel.current.start === 0 && sel.current.end === 0) { commit(); p.onBackspaceAtStart(b, latest.current); }
        }}
        inputAccessoryViewID={Platform.OS === 'ios' ? ACCESSORY : undefined}
        placeholder={b.type === 'heading' ? 'Título' : b.type === 'task' ? 'Tarefa' : b.type === 'paragraph' ? '' : ' '}
        placeholderTextColor={t.textFaint}
        style={textStyle}
      />
      {b.type === 'task' && task?.due_date ? <Pressable onPress={() => router.push(`/task/${task.id}`)} hitSlop={6} style={{ paddingTop: 5 }}><Icon name="calendar" size={13} color={t.textMuted} /></Pressable> : null}
      {b.type === 'task' && task && !task.due_date ? <Pressable onPress={() => router.push(`/task/${task.id}`)} hitSlop={6} style={{ paddingTop: 5, opacity: 0.6 }}><Icon name="chevronRight" size={12} color={t.textFaint} /></Pressable> : null}
    </View>
  );
});

function ImageBlock({ b }: { b: B }) {
  const { t } = useTheme();
  const content = parseContent(b);
  const local = b.ref_id ? localAttachmentUri(b.ref_id) : null;
  const remote = b.ref_id ? fileSource(b.ref_id) : null;
  const src = local ? { uri: local } : remote ?? (content.src ? { uri: String(content.src) } : null);
  if (!src) return null;
  return (
    <Pressable onPress={() => content.src && Linking.openURL(String(content.src))} style={{ marginVertical: 6 }}>
      <Image source={src} style={[styles.image, { backgroundColor: t.surface }]} contentFit="cover" transition={150} />
      {content.alt ? <Text style={{ color: t.textMuted, fontSize: 12, marginTop: 4 }}>{String(content.alt)}</Text> : null}
    </Pressable>
  );
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function AudioBlock({ b, attachmentId }: { b?: B; attachmentId?: string }) {
  const { t } = useTheme();
  const id = attachmentId ?? b?.ref_id ?? '';
  const att = useQuery(() => (id ? attachment(id) : null), [id]);
  const upload = useQuery(() => (id ? one<any>('SELECT status, error FROM uploads WHERE attachment_id = ?', id) : null), [id]);
  const local = id ? localAttachmentUri(id) : null;
  const remote = id ? fileSource(id) : null;
  const player = useAudioPlayer(local ? { uri: local } : remote ? { uri: remote.uri, headers: remote.headers } : null);
  const st = useAudioPlayerStatus(player);
  const duration = st.duration || (att?.duration_ms ? att.duration_ms / 1000 : 0);
  const progress = duration ? Math.min(1, st.currentTime / duration) : 0;
  const [showTranscript, setShowTranscript] = useState(false);
  const status = !att ? null : att.upload_status !== 'done' && upload?.status !== 'pending' ? 'Enviando…'
    : audioStage({ audio_upload: att.upload_status, audio_status: att.transcript_status, audio_summary_status: att.summary_status, audio_transcript: att.transcript });
  const topics = att?.summary ? summaryTopics(att.summary) : [];
  // The voice-task clip has no note, so it never gets a summary; only notes do.
  const summarised = att?.owner_type === 'note';
  return (
    <View style={[styles.audio, { backgroundColor: t.surface }]}>
      <View style={styles.audioTop}>
        <Pressable onPress={() => { if (st.playing) player.pause(); else { if (st.didJustFinish || (duration && st.currentTime >= duration - 0.2)) player.seekTo(0); player.play(); } }}
          style={[styles.play, { backgroundColor: t.accent }]} accessibilityLabel={st.playing ? 'Pausar' : 'Tocar'}>
          <Icon name={st.playing ? 'pause' : 'play'} size={15} color="#fff" />
        </Pressable>
        <View style={{ flex: 1, gap: 6 }}>
          <View style={[styles.track, { backgroundColor: t.border }]}><View style={[styles.trackFill, { width: `${progress * 100}%`, backgroundColor: t.accent }]} /></View>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ color: t.textMuted, fontSize: 12 }}>{fmt(st.currentTime)}</Text>
            <Text style={{ color: t.textMuted, fontSize: 12 }}>{duration ? fmt(duration) : '--:--'}</Text>
          </View>
        </View>
      </View>
      {topics.length > 0 && (
        <View style={[styles.summary, { backgroundColor: t.card }]}>
          <View style={styles.summaryHead}><Icon name="sparkles" size={12} color={t.accent} /><Text style={[styles.summaryLabel, { color: t.accent }]}>RESUMO</Text></View>
          {topics.map((x, i) => (
            <View key={i} style={{ flexDirection: 'row', gap: 8 }}>
              <Text style={{ color: t.accent, fontSize: 15, lineHeight: 21 }}>•</Text>
              <Text selectable style={[styles.transcript, { color: t.text, flex: 1, fontWeight: x.startsWith('Pendência:') ? '600' : '400' }]}>{x}</Text>
            </View>
          ))}
        </View>
      )}
      {att?.transcript ? (topics.length ? (
        <>
          <Pressable onPress={() => setShowTranscript((v) => !v)} hitSlop={6} style={styles.summaryHead}>
            <Icon name={showTranscript ? 'chevronDown' : 'chevronRight'} size={11} color={t.textMuted} />
            <Text style={[styles.summaryLabel, { color: t.textMuted }]}>TRANSCRIÇÃO</Text>
          </Pressable>
          {showTranscript ? <Text selectable style={[styles.transcript, { color: t.text }]}>{att.transcript}</Text> : null}
        </>
      ) : <Text selectable style={[styles.transcript, { color: t.text }]}>{att.transcript}</Text>) : null}
      {status && (summarised || att?.transcript_status !== 'done') ? (
        <View style={styles.summaryHead}>
          {status.endsWith('…') ? <ActivityIndicator size="small" color={t.textFaint} style={{ transform: [{ scale: 0.7 }], width: 14, height: 14 }} /> : null}
          <Text style={{ color: status.startsWith('Falha') ? t.danger : t.textFaint, fontSize: 13 }}>{status}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  blockRow: { flexDirection: 'row', alignItems: 'flex-start' },
  text: { flex: 1, fontSize: 17, lineHeight: 24, paddingVertical: 3, paddingTop: 3 },
  marker: { width: 20, fontSize: 17, lineHeight: 30 },
  num: { width: 26, fontSize: 16, fontVariant: ['tabular-nums'] },
  divider: { paddingVertical: 14 },
  image: { width: '100%', aspectRatio: 4 / 3, borderRadius: 12 },
  fileBox: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 12, marginVertical: 4 },
  linkBox: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  audio: { borderRadius: 14, padding: 12, gap: 10, marginVertical: 6 },
  audioTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  play: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  track: { height: 4, borderRadius: 2, overflow: 'hidden' },
  trackFill: { height: 4 },
  transcript: { fontSize: 15, lineHeight: 21 },
  summary: { borderRadius: 12, padding: 12, gap: 6 },
  summaryHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  summaryLabel: { fontSize: 11.5, fontWeight: '800', letterSpacing: 0.6 },
  toolbar: { flexDirection: 'row', alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, height: 46 },
  toolbarInner: { alignItems: 'center', paddingHorizontal: 6, gap: 2 },
  toolBtn: { height: 36, minWidth: 38, borderRadius: 9, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  toolSep: { width: StyleSheet.hairlineWidth, height: 22, marginHorizontal: 6 },
});

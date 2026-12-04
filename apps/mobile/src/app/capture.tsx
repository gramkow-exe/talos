// Quick capture sheet: natural-language task ("Ligar contador amanhã 9h"), a task by voice (the Mac
// transcribes it and Claude picks the list), or an audio note.
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from 'expo-audio';
import { dayLabel } from '@talos/ui';
import { Chip } from '@/components/ui';
import { Icon } from '@/components/Icon';
import { parseCapture } from '@/lib/nl';
import { captureTask, inboxId } from '@/lib/actions';
import { saveRecording, saveVoiceClip, voiceClipToAudio } from '@/lib/audioCapture';
import { processVoiceTask, type VoiceTaskResult } from '@/lib/voiceTask';
import { useQuery } from '@/lib/store';
import { lists } from '@/lib/queries';
import { priorityColor, useTheme } from '@/lib/theme';

const fmt = (ms: number) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

export default function Capture() {
  const { t } = useTheme();
  const params = useLocalSearchParams<{ record?: 'note' | 'task'; folder?: string }>();
  const [text, setText] = useState('');
  const [listId, setListId] = useState<string>(() => inboxId());
  const [priority, setPriority] = useState(0);
  const [recording, setRecording] = useState<null | 'note' | 'task'>(null);
  const [voice, setVoice] = useState<null | { state: 'working' } | { state: 'done'; r: VoiceTaskResult }>(null);
  const all = useQuery(() => lists());
  const parsed = text.trim() ? parseCapture(text) : null;
  const recorder = useAudioRecorder({ ...RecordingPresets.HIGH_QUALITY, isMeteringEnabled: true });
  const rs = useAudioRecorderState(recorder, 150);
  const input = useRef<any>(null);
  const [levels, setLevels] = useState<number[]>([]);
  useEffect(() => { if (recording && rs.metering !== undefined) setLevels((l) => [...l.slice(-38), Math.max(0.06, Math.min(1, (rs.metering! + 55) / 55))]); }, [rs.durationMillis]);

  const submit = () => {
    if (!parsed?.title) return;
    captureTask(parsed.title, parsed.due, { listId, priority });
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    router.back();
  };

  const startRec = async (purpose: 'note' | 'task') => {
    const perm = await requestRecordingPermissionsAsync();
    if (!perm.granted) { Alert.alert('Microfone bloqueado', 'Permita o acesso ao microfone nos Ajustes do sistema para gravar áudio.'); return; }
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, allowsBackgroundRecording: true, shouldPlayInBackground: true });
    await recorder.prepareToRecordAsync();
    recorder.record();
    setLevels([]);
    setRecording(purpose);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  };
  // Opened from Notas › Áudios (or a shortcut): start recording right away.
  useEffect(() => { if (params.record === 'note' || params.record === 'task') startRec(params.record); }, []);
  const stopRec = async (save: boolean) => {
    const dur = rs.durationMillis;
    const purpose = recording;
    await recorder.stop();
    setRecording(null);
    await setAudioModeAsync({ allowsRecording: false, allowsBackgroundRecording: false }).catch(() => {});
    if (!save || !recorder.uri) return;
    if (purpose === 'task') {
      const attId = saveVoiceClip(recorder.uri, dur);
      setVoice({ state: 'working' });
      try {
        const r = await processVoiceTask(attId);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        setVoice({ state: 'done', r });
      } catch (e: any) {
        setVoice(null);
        const d = new Date(); const pad = (n: number) => String(n).padStart(2, '0');
        const noteId = voiceClipToAudio(attId, `Tarefa por voz ${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`);
        Alert.alert('Não consegui criar a tarefa agora', `${e?.message ?? e}\n\nO áudio ficou salvo em Notas › Áudios.`, [{ text: 'OK', onPress: () => router.back() }, { text: 'Abrir áudio', onPress: () => { router.back(); setTimeout(() => router.push(`/note/${noteId}`), 350); } }]);
      }
      return;
    }
    const noteId = saveRecording(recorder.uri, dur, { folderId: params.folder || null });
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    router.back();
    setTimeout(() => router.push(`/note/${noteId}`), 350);
  };

  if (voice?.state === 'working') {
    return (
      <View style={[styles.wrap, { backgroundColor: t.card, alignItems: 'center', paddingVertical: 48 }]}>
        <ActivityIndicator size="large" color={t.accent} />
        <Text style={[styles.recLabel, { color: t.text, fontSize: 17 }]}>Transcrevendo e organizando…</Text>
        <Text style={{ color: t.textFaint, fontSize: 13, textAlign: 'center' }}>O Mac transcreve o áudio e o Claude escolhe a lista certa.</Text>
      </View>
    );
  }
  if (voice?.state === 'done') {
    const { r } = voice;
    return (
      <View style={[styles.wrap, { backgroundColor: t.card }]}>
        <Text style={{ color: t.success, fontWeight: '700', fontSize: 15 }}>{r.tasks.length === 1 ? 'Tarefa criada' : `${r.tasks.length} tarefas criadas`}</Text>
        {r.tasks.map((x) => (
          <Pressable key={x.id} onPress={() => { router.back(); setTimeout(() => router.push(`/task/${x.id}`), 350); }} style={[styles.result, { backgroundColor: t.surface }]}>
            <Text style={{ color: t.text, fontSize: 17, fontWeight: '600' }}>{x.title}</Text>
            <Text style={{ color: t.textMuted, fontSize: 13 }}>{[x.list_name ?? 'Inbox', x.due_date ? dayLabel(x.due_date) + (x.due_time ? ` · ${x.due_time}` : '') : null, x.priority === 3 ? 'alta' : x.priority === 2 ? 'média' : null].filter(Boolean).join(' · ')}</Text>
          </Pressable>
        ))}
        <Text style={{ color: t.textFaint, fontSize: 13 }} numberOfLines={3}>“{r.transcript}”{r.via === 'parser' ? ' · sem Claude: foi para o Inbox' : ''}</Text>
        <Pressable onPress={() => router.back()} style={[styles.okBtn, { backgroundColor: t.accent }]}><Text style={{ color: '#fff', fontWeight: '700', fontSize: 16 }}>OK</Text></Pressable>
      </View>
    );
  }

  if (recording) {
    return (
      <View style={[styles.wrap, { backgroundColor: t.card, alignItems: 'center' }]}>
        <Text style={[styles.recLabel, { color: t.textMuted }]}>{recording === 'task' ? 'Diga a tarefa (ex.: “ligar pro contador amanhã às 9”)' : 'Gravando nota de áudio'}</Text>
        <Text style={[styles.timer, { color: t.text }]}>{fmt(rs.durationMillis)}</Text>
        <View style={styles.wave}>
          {Array.from({ length: 40 }, (_, i) => levels[i - (40 - levels.length)] ?? 0.06).map((l, i) => <View key={i} style={[styles.bar, { height: 6 + l * 46, backgroundColor: t.accent, opacity: 0.35 + l * 0.65 }]} />)}
        </View>
        <View style={styles.recActions}>
          <Pressable onPress={() => stopRec(false)} style={[styles.recSecondary, { backgroundColor: t.surface }]}><Icon name="close" size={20} color={t.textMuted} /></Pressable>
          <Pressable onPress={() => stopRec(true)} style={[styles.recStop, { backgroundColor: t.accent }]}><Icon name="stop" size={24} color="#fff" /></Pressable>
          <View style={{ width: 52 }} />
        </View>
        <Text style={{ color: t.textFaint, fontSize: 13, textAlign: 'center' }}>{recording === 'task' ? 'Ao parar, o Mac transcreve e cria a tarefa na lista que combinar.' : 'Continua gravando com a tela bloqueada. O Mac transcreve quando o áudio chegar lá.'}</Text>
      </View>
    );
  }

  return (
    <View style={[styles.wrap, { backgroundColor: t.card }]}>
      <View style={styles.inputRow}>
        <TextInput ref={input} autoFocus value={text} onChangeText={setText} onSubmitEditing={submit} returnKeyType="done" placeholder="O que precisa ser feito?"
          placeholderTextColor={t.textFaint} style={[styles.input, { color: t.text, flex: 1 }]} multiline blurOnSubmit submitBehavior="submit" />
        <Pressable onPress={() => startRec('task')} hitSlop={8} style={[styles.voiceBtn, { backgroundColor: t.accentSoft }]} accessibilityLabel="Tarefa por voz">
          <Icon name="waveform" size={19} color={t.accent} />
        </Pressable>
      </View>
      <View style={styles.preview}>
        {parsed?.due ? (
          <View style={[styles.when, { backgroundColor: t.accentSoft }]}>
            <Icon name="calendar" size={12} color={t.accent} />
            <Text style={{ color: t.accent, fontWeight: '700', fontSize: 13 }}>{dayLabel(parsed.due.date)}{parsed.due.time ? ` · ${parsed.due.time}` : ''}</Text>
            {parsed.due.time ? <Icon name="bell" size={11} color={t.accent} /> : null}
          </View>
        ) : <Text style={{ color: t.textFaint, fontSize: 13 }}>Dica: “Ligar contador amanhã 9h” cria a tarefa com lembrete.</Text>}
      </View>
      {/* Plain View: a ScrollView inside a native form sheet gets attached to the sheet's scroll handling. */}
      <View style={styles.chips}>
        <Chip icon="flag" label={['Prioridade', 'Baixa', 'Média', 'Alta'][priority]} active={priority > 0} color={priority ? priorityColor(priority, t) : undefined}
          onPress={() => { Haptics.selectionAsync().catch(() => {}); setPriority((p) => (p + 1) % 4); }} />
        {all.slice(0, 8).map((l) => <Chip key={l.id} label={l.name} icon={l.system_key === 'inbox' ? 'inbox' : undefined} active={l.id === listId} onPress={() => setListId(l.id)} />)}
      </View>
      <View style={styles.bottom}>
        <Pressable onPress={() => startRec('note')} style={[styles.mic, { backgroundColor: t.surface }]} accessibilityLabel="Gravar nota de áudio">
          <Icon name="mic" size={18} color={t.textMuted} />
          <Text style={{ color: t.textMuted, fontWeight: '600', fontSize: 14 }}>Nota de áudio</Text>
        </Pressable>
        <View style={{ flex: 1 }} />
        <Pressable onPress={submit} disabled={!parsed?.title} style={[styles.send, { backgroundColor: parsed?.title ? t.accent : t.surface }]} accessibilityLabel="Adicionar">
          <Icon name="arrowUp" size={30} color={parsed?.title ? '#fff' : t.textFaint} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { padding: 18, paddingTop: 24, paddingBottom: 28, gap: 14 },
  inputRow: { minHeight: 56, flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  voiceBtn: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  result: { borderRadius: 14, padding: 14, gap: 4 },
  okBtn: { height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  input: { fontSize: 22, fontWeight: '600', letterSpacing: -0.3 },
  preview: { flexDirection: 'row', minHeight: 26, alignItems: 'center' },
  when: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, height: 26, borderRadius: 13 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  bottom: { flexDirection: 'row', alignItems: 'center' },
  mic: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  send: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  recLabel: { fontSize: 14, fontWeight: '600', marginTop: 8 },
  timer: { fontSize: 48, fontWeight: '300', fontVariant: ['tabular-nums'] },
  wave: { flexDirection: 'row', alignItems: 'center', gap: 3, height: 60 },
  bar: { width: 4, borderRadius: 2 },
  recActions: { flexDirection: 'row', alignItems: 'center', gap: 36, marginVertical: 8 },
  recSecondary: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  recStop: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center' },
});

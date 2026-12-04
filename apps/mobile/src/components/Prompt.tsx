// Cross-platform text prompt (Alert.prompt is iOS-only).
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTheme } from '@/lib/theme';

export function Prompt({ visible, title, placeholder, initial = '', confirm = 'Criar', onCancel, onSubmit }: {
  visible: boolean; title: string; placeholder?: string; initial?: string; confirm?: string; onCancel: () => void; onSubmit: (v: string) => void;
}) {
  const { t } = useTheme();
  const [v, setV] = useState(initial);
  useEffect(() => { if (visible) setV(initial); }, [visible, initial]);
  const submit = () => { if (v.trim()) onSubmit(v.trim()); };
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.backdrop}>
        <View style={[styles.box, { backgroundColor: t.cardElevated }]}>
          <Text style={[styles.title, { color: t.text }]}>{title}</Text>
          <TextInput autoFocus value={v} onChangeText={setV} placeholder={placeholder} placeholderTextColor={t.textFaint} onSubmitEditing={submit}
            style={[styles.input, { backgroundColor: t.surface, color: t.text }]} returnKeyType="done" />
          <View style={styles.actions}>
            <Pressable onPress={onCancel} style={styles.btn}><Text style={{ color: t.textMuted, fontSize: 16, fontWeight: '600' }}>Cancelar</Text></Pressable>
            <Pressable onPress={submit} style={styles.btn}><Text style={{ color: t.accent, fontSize: 16, fontWeight: '700' }}>{confirm}</Text></Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', padding: 32 },
  box: { width: '100%', maxWidth: 360, borderRadius: 20, padding: 20, gap: 14 },
  title: { fontSize: 18, fontWeight: '700' },
  input: { height: 46, borderRadius: 12, paddingHorizontal: 14, fontSize: 16 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  btn: { paddingHorizontal: 12, paddingVertical: 8 },
});

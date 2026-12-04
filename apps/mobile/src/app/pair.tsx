// First launch: pair with the Mac by scanning the QR code, pasting the talos://pair link,
// or typing the code + the Mac's address.
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@/components/ui';
import { Icon, type IconName } from '@/components/Icon';
import { pair, parsePairLink, type PairPayload } from '@/lib/pairing';
import { onPaired } from '@/lib/session';
import { useTheme } from '@/lib/theme';

type Mode = 'scan' | 'link' | 'manual';

export default function Pair() {
  const { t } = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ d?: string }>();
  const [mode, setMode] = useState<Mode>('scan');
  const [perm, requestPerm] = useCameraPermissions();
  const [link, setLink] = useState('');
  const [code, setCode] = useState('');
  const [host, setHost] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scanned = useRef(false);

  const go = async (p: { code: string; urls: string[]; name?: string }) => {
    setBusy(true); setError(null);
    try {
      await pair(p.code, p.urls, p.name);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      onPaired();
    } catch (e: any) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      setError(e?.message ?? String(e));
      scanned.current = false;
    } finally { setBusy(false); }
  };
  const fromPayload = (p: PairPayload | null) => {
    if (!p) { setError('Link de pareamento inválido.'); return; }
    if (!p.urls.length) { setCode(p.code); setMode('manual'); setError('O link não traz o endereço do Mac. Informe-o abaixo.'); return; }
    go({ code: p.code, urls: p.urls, name: p.name });
  };

  useEffect(() => { if (params.d) fromPayload(parsePairLink(`talos://pair?d=${params.d}`)); }, [params.d]);

  const tabs: [Mode, string, IconName][] = [['scan', 'QR code', 'qr'], ['link', 'Link', 'link'], ['manual', 'Código', 'keyboard']];

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.chrome }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 30, paddingBottom: insets.bottom + 30, paddingHorizontal: 20, gap: 18 }} keyboardShouldPersistTaps="handled">
        <View style={{ gap: 8 }}>
          <View style={[styles.logo, { backgroundColor: t.accent }]}><Icon name="sparkles" size={26} color="#fff" /></View>
          <Text style={[styles.title, { color: t.chromeText }]}>Conectar ao Mac</Text>
          <Text style={[styles.lead, { color: t.chromeMuted }]}>No Mac, abra o Talos e escolha “Parear aparelho” (ou rode <Text style={{ fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' }}>talos pair</Text>). Seus dados ficam neste aparelho e sincronizam quando o Mac estiver ao alcance.</Text>
        </View>

        <View style={[styles.segment, { backgroundColor: t.chromeHover }]}>
          {tabs.map(([m, label, icon]) => (
            <Pressable key={m} onPress={() => { setMode(m); setError(null); }} style={[styles.segBtn, mode === m && { backgroundColor: t.card }]}>
              <Icon name={icon} size={14} color={mode === m ? t.text : t.chromeMuted} />
              <Text style={{ color: mode === m ? t.text : t.chromeMuted, fontWeight: '600', fontSize: 14 }}>{label}</Text>
            </Pressable>
          ))}
        </View>

        <View style={[styles.card, { backgroundColor: t.card }]}>
          {mode === 'scan' && (
            !perm?.granted ? (
              <View style={{ gap: 12, alignItems: 'center', padding: 8 }}>
                <Icon name="qr" size={40} color={t.textFaint} />
                <Text style={{ color: t.textMuted, textAlign: 'center', fontSize: 15 }}>Permita o uso da câmera para ler o QR code mostrado no Mac.</Text>
                <Button label="Permitir câmera" onPress={requestPerm} style={{ alignSelf: 'stretch' }} />
              </View>
            ) : (
              <View style={styles.cameraWrap}>
                <CameraView style={StyleSheet.absoluteFill} facing="back" selectedLens="AVCaptureDeviceTypeBuiltInWideAngleCamera" autofocus="on" barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                  onBarcodeScanned={busy ? undefined : ({ data }) => {
                    if (scanned.current) return;
                    const p = parsePairLink(data);
                    if (!p) return;
                    scanned.current = true;
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                    fromPayload(p);
                  }} />
                <View style={styles.frame} pointerEvents="none" />
              </View>
            )
          )}
          {mode === 'link' && (
            <View style={{ gap: 12 }}>
              <TextInput value={link} onChangeText={setLink} placeholder="talos://pair?d=…" placeholderTextColor={t.textFaint} autoCapitalize="none" autoCorrect={false}
                multiline style={[styles.input, { backgroundColor: t.surface, color: t.text, minHeight: 80 }]} />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Button kind="secondary" icon="doc" label="Colar" onPress={async () => setLink(await Clipboard.getStringAsync())} style={{ flex: 1 }} />
                <Button label="Conectar" onPress={() => fromPayload(parsePairLink(link))} disabled={!link.trim()} loading={busy} style={{ flex: 1 }} />
              </View>
            </View>
          )}
          {mode === 'manual' && (
            <View style={{ gap: 12 }}>
              <Text style={[styles.label, { color: t.textMuted }]}>Código de pareamento</Text>
              <TextInput value={code} onChangeText={(v) => setCode(v.toUpperCase())} placeholder="ABCD2345" placeholderTextColor={t.textFaint} autoCapitalize="characters" autoCorrect={false}
                maxLength={12} style={[styles.input, styles.code, { backgroundColor: t.surface, color: t.text }]} />
              <Text style={[styles.label, { color: t.textMuted }]}>Endereço do Mac</Text>
              <TextInput value={host} onChangeText={setHost} placeholder="100.x.y.z:7779 ou meu-mac.local:7779" placeholderTextColor={t.textFaint} autoCapitalize="none" autoCorrect={false} keyboardType="url"
                style={[styles.input, { backgroundColor: t.surface, color: t.text }]} />
              <Text style={{ color: t.textFaint, fontSize: 12 }}>Tailscale (100.x ou *.ts.net) funciona em qualquer lugar; na mesma rede Wi-Fi use o nome .local. Porta padrão 7779.</Text>
              <Button label="Conectar" onPress={() => go({ code, urls: host.split(/[\s,]+/).filter(Boolean) })} disabled={code.trim().length < 6 || !host.trim()} loading={busy} />
            </View>
          )}
          {busy && mode === 'scan' ? <View style={styles.busy}><ActivityIndicator color={t.accent} /><Text style={{ color: t.textMuted }}>Conectando…</Text></View> : null}
          {error ? <View style={[styles.error, { backgroundColor: t.danger + '14' }]}><Icon name="warning" size={14} color={t.danger} /><Text style={{ color: t.danger, flex: 1, fontSize: 14 }}>{error}</Text></View> : null}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  logo: { width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  title: { fontSize: 34, fontWeight: '800', letterSpacing: -0.8 },
  lead: { fontSize: 15, lineHeight: 21 },
  segment: { flexDirection: 'row', borderRadius: 12, padding: 3 },
  segBtn: { flex: 1, flexDirection: 'row', gap: 6, height: 34, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  card: { borderRadius: 20, padding: 16, gap: 12 },
  cameraWrap: { height: 300, borderRadius: 14, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: '#000' },
  frame: { width: 200, height: 200, borderRadius: 24, borderWidth: 3, borderColor: 'rgba(255,255,255,0.85)' },
  input: { borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16 },
  code: { fontSize: 24, fontWeight: '700', letterSpacing: 4, textAlign: 'center' },
  label: { fontSize: 13, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.4 },
  busy: { flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' },
  error: { flexDirection: 'row', gap: 8, alignItems: 'center', padding: 12, borderRadius: 12 },
});

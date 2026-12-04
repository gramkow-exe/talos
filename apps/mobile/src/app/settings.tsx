// Ajustes: device/pairing, Mac address, sync, appearance, unpair.
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { Card, Row, SectionHeader } from '@/components/ui';
import { Icon } from '@/components/Icon';
import { baseUrls, currentBaseUrl } from '@/lib/api';
import { getState, one } from '@/lib/db';
import { syncNow, syncStatus } from '@/lib/sync';
import { unpair } from '@/lib/session';
import { useQuery } from '@/lib/store';
import { rescheduleReminders } from '@/lib/notifications';
import { palette, useTheme, type AppearancePref } from '@/lib/theme';
import { dayLabel, timeOf } from '@talos/ui';
import { ymdLocal } from '@/lib/dates';

export default function Settings() {
  const { t, pref, setPref } = useTheme();
  const s = syncStatus.use();
  const info = useQuery(() => ({
    mac: getState('macName'), deviceId: getState('deviceId'), pairedAt: getState('pairedAt'), lastSeq: getState('lastSeq'),
    url: currentBaseUrl(), urls: baseUrls(), rejected: getState('lastRejected'),
    uploads: one<any>(`SELECT count(*) AS n FROM uploads WHERE status = 'pending'`)?.n ?? 0,
  }));
  const last = s.lastSyncAt ? `${dayLabel(ymdLocal(new Date(s.lastSyncAt)))} ${timeOf(s.lastSyncAt)}` : 'nunca';
  const stateLabel = { idle: 'Sincronizado', syncing: 'Sincronizando…', offline: 'Mac fora de alcance', error: 'Erro', unpaired: 'Não pareado' }[s.state];

  return (
    <ScrollView style={{ backgroundColor: t.surface }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 12, paddingBottom: 60 }}>
      <Card padded={false}>
        <SectionHeader title="Mac" />
        <Row icon="laptop" iconColor={t.accent} label={info.mac ?? 'Mac'} value={s.connected ? 'conectado' : stateLabel} />
        <Row icon="link" label="Endereço" value={info.url ?? '—'} />
        {info.urls.length > 1 ? <Text style={[styles.foot, { color: t.textFaint }]}>Também tenta: {info.urls.filter((u) => u !== info.url).join(', ')}</Text> : null}
        <Row icon="sync" iconColor={palette.blue} label="Sincronizar agora" value={s.state === 'syncing' ? '…' : last} onPress={() => syncNow()} last />
      </Card>
      {s.error ? <Text style={[styles.err, { color: t.danger }]}>{s.error}</Text> : null}

      <Card padded={false}>
        <SectionHeader title="Sincronização" />
        <Row label="Alterações pendentes" value={String(s.pending)} />
        <Row label="Áudios aguardando envio" value={String(info.uploads)} />
        <Row label="Posição (seq)" value={info.lastSeq ?? '0'} />
        <Row label="Reagendar notificações" onPress={() => rescheduleReminders().then(() => Alert.alert('Pronto', 'Lembretes reagendados neste aparelho.'))} last />
      </Card>
      {info.rejected ? <Text style={[styles.foot, { color: t.textFaint }]}>Última alteração recusada pelo Mac: {info.rejected}</Text> : null}

      <Card padded={false}>
        <SectionHeader title="Aparência" />
        <View style={[styles.segment, { backgroundColor: t.surface }]}>
          {([['system', 'Sistema'], ['light', 'Claro'], ['dark', 'Escuro']] as [AppearancePref, string][]).map(([p, label]) => (
            <Pressable key={p} onPress={() => setPref(p)} style={[styles.segBtn, pref === p && { backgroundColor: t.card }]}>
              <Text style={{ color: pref === p ? t.text : t.textMuted, fontWeight: '600' }}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </Card>

      <Card padded={false}>
        <SectionHeader title="Este aparelho" />
        <Row icon="person" label={Device.deviceName ?? (Platform.OS === 'ios' ? 'iPhone' : 'Android')} value={`${Platform.OS} ${Device.osVersion ?? ''}`} />
        <Row label="ID" value={info.deviceId ? info.deviceId.slice(0, 13) + '…' : '—'} />
        <Row label="Pareado em" value={info.pairedAt ? dayLabel(ymdLocal(new Date(info.pairedAt))) : '—'} />
        <Row label="Versão" value={Constants.expoConfig?.version ?? '—'} last />
      </Card>

      <Card padded={false}>
        <Row label="Desconectar do Mac" destructive last onPress={() => Alert.alert('Desconectar do Mac?', s.pending ? `${s.pending} alteração(ões) ainda não sincronizada(s) serão perdidas.` : 'Os dados locais deste aparelho serão apagados. No Mac nada muda.', [
          { text: 'Cancelar', style: 'cancel' },
          { text: 'Desconectar', style: 'destructive', onPress: () => unpair() },
        ])} />
      </Card>
      <View style={{ alignItems: 'center', paddingTop: 8, gap: 4 }}>
        <Icon name="sparkles" size={14} color={t.textFaint} />
        <Text style={{ color: t.textFaint, fontSize: 12 }}>Talos · offline-first</Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  foot: { fontSize: 12, paddingHorizontal: 16, paddingBottom: 10, marginTop: -6 },
  err: { fontSize: 13, paddingHorizontal: 8, paddingBottom: 12, marginTop: -4 },
  segment: { flexDirection: 'row', borderRadius: 11, padding: 3, margin: 14, marginTop: 6 },
  segBtn: { flex: 1, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
});

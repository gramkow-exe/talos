import { Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { NativeTabs } from 'expo-router/native-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { useTheme } from '@/lib/theme';
import { Icon } from '@/components/Icon';

export default function TabsLayout() {
  const { t } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: t.chrome }}>
      <NativeTabs tintColor={t.accent} minimizeBehavior="onScrollDown">
        <NativeTabs.Trigger name="index">
          <NativeTabs.Trigger.Label>Hoje</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf={{ default: 'sun.max', selected: 'sun.max.fill' }} md="wb_sunny" />
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="lists">
          <NativeTabs.Trigger.Label>Listas</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf={{ default: 'tray', selected: 'tray.fill' }} md="inbox" />
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="calendar">
          <NativeTabs.Trigger.Label>Agenda</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf="calendar" md="calendar_month" />
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="notes">
          <NativeTabs.Trigger.Label>Notas</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf={{ default: 'note.text', selected: 'note.text' }} md="description" />
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="automation">
          <NativeTabs.Trigger.Label>Automação</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf={{ default: 'bolt', selected: 'bolt.fill' }} md="bolt" />
        </NativeTabs.Trigger>
      </NativeTabs>
      <Pressable
        accessibilityLabel="Captura rápida"
        onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}); router.push('/capture'); }}
        style={({ pressed }) => [styles.fab, { bottom: insets.bottom + 70, backgroundColor: t.accent, transform: [{ scale: pressed ? 0.93 : 1 }] }]}
      >
        <Icon name="plus" size={26} color="#fff" weight="semibold" />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  fab: {
    position: 'absolute', right: 20, width: 58, height: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center',
    shadowColor: '#F2542D', shadowOpacity: 0.45, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 8,
  },
});

// Shared building blocks in the Woday style: dark chrome, white floating cards, big bold titles.
import { type ReactNode } from 'react';
import { ActivityIndicator, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useEffect, useRef, useState } from 'react';
import { Animated } from 'react-native';
import { pill, radius, useTheme } from '@/lib/theme';
import { syncStatus, syncNow } from '@/lib/sync';
import { Icon, type IconName } from './Icon';

export function Screen({ title, subtitle, right, children, refreshable = true, contentStyle, header }: {
  title: string; subtitle?: string; right?: ReactNode; children: ReactNode; refreshable?: boolean; contentStyle?: StyleProp<ViewStyle>; header?: ReactNode;
}) {
  const { t } = useTheme();
  const insets = useSafeAreaInsets();
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = async () => { setRefreshing(true); await syncNow(); setRefreshing(false); };
  // The scroll view starts below the status bar/Dynamic Island. Relying on iOS's automatic content inset
  // broke when the content shrank (e.g. Notas → Áudios): RN clamps the offset to 0 and the header slid
  // under the camera.
  return (
    <View style={{ flex: 1, backgroundColor: t.chrome, paddingTop: insets.top }}>
    <ScrollView
      style={{ flex: 1, backgroundColor: t.chrome }}
      contentContainerStyle={[{ paddingTop: 8, paddingBottom: insets.bottom + 120, paddingHorizontal: 12 }, contentStyle]}
      keyboardShouldPersistTaps="handled"
      contentInsetAdjustmentBehavior="never"
      refreshControl={refreshable ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.chromeMuted} /> : undefined}
    >
      <View style={styles.topRow}>
        <Text style={[styles.subtitle, { color: t.chromeMuted }]} numberOfLines={1}>{subtitle ?? ''}</Text>
        <View style={styles.titleRight}>{right}<SyncBadge /></View>
      </View>
      <Text style={[styles.title, { color: t.chromeText }]} numberOfLines={1} adjustsFontSizeToFit>{title}</Text>
      {header}
      {children}
    </ScrollView>
    </View>
  );
}

export function HeaderButton({ icon, onPress, label }: { icon: IconName; onPress: () => void; label: string }) {
  const { t } = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityLabel={label} hitSlop={8} style={({ pressed }) => [styles.headerBtn, { backgroundColor: pressed ? t.chromeActive : t.chromeHover }]}>
      <Icon name={icon} size={17} color={t.chromeText} />
    </Pressable>
  );
}

export function SyncBadge() {
  const { t } = useTheme();
  const s = syncStatus.use();
  const map = {
    idle: { color: t.success, label: s.pending ? `${s.pending} pendente${s.pending > 1 ? 's' : ''}` : 'Sincronizado' },
    syncing: { color: t.accent, label: 'Sincronizando' },
    offline: { color: t.textFaint, label: s.pending ? `Offline · ${s.pending}` : 'Offline' },
    error: { color: t.danger, label: 'Erro' },
    unpaired: { color: t.textFaint, label: 'Sem Mac' },
  } as const;
  const m = map[s.state];
  return (
    <Pressable onPress={() => syncNow()} hitSlop={6} style={[styles.syncBadge, { backgroundColor: t.chromeHover }]} accessibilityLabel={`Sincronização: ${m.label}`}>
      {s.state === 'syncing' ? <ActivityIndicator size="small" color={t.chromeMuted} style={{ transform: [{ scale: 0.6 }], width: 10, height: 10 }} /> : <View style={[styles.dot, { backgroundColor: m.color }]} />}
      {s.state === 'idle' && !s.pending ? null : <Text style={[styles.syncText, { color: t.chromeMuted }]}>{m.label}</Text>}
    </Pressable>
  );
}

export function Card({ children, style, padded = true }: { children: ReactNode; style?: StyleProp<ViewStyle>; padded?: boolean }) {
  const { t } = useTheme();
  return <View style={[styles.card, { backgroundColor: t.card }, padded && { paddingVertical: 6 }, style]}>{children}</View>;
}

export function SectionHeader({ title, count, accent, right, style }: { title: string; count?: number; accent?: boolean; right?: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { t } = useTheme();
  return (
    <View style={[styles.section, style]}>
      <Text style={[styles.sectionTitle, { color: accent ? t.accent : t.text }]}>{title}</Text>
      {count !== undefined ? <Text style={[styles.sectionCount, { color: t.textFaint }]}>{count}</Text> : null}
      <View style={{ flex: 1 }} />
      {right}
    </View>
  );
}

export function Pill({ label, color, icon, style, textStyle }: { label: string; color?: string | null; icon?: IconName; style?: StyleProp<ViewStyle>; textStyle?: StyleProp<TextStyle> }) {
  const { scheme } = useTheme();
  const p = pill(label, color, scheme);
  return (
    <View style={[styles.pill, { backgroundColor: p.bg }, style]}>
      {icon ? <Icon name={icon} size={10} color={p.fg} /> : null}
      <Text style={[styles.pillText, { color: p.fg }, textStyle]} numberOfLines={1}>{label}</Text>
    </View>
  );
}

export function Chip({ label, icon, active, onPress, color }: { label: string; icon?: IconName; active?: boolean; onPress?: () => void; color?: string }) {
  const { t } = useTheme();
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.chip, { backgroundColor: active ? (color ?? t.accent) : t.surface, opacity: pressed ? 0.7 : 1 }]}>
      {icon ? <Icon name={icon} size={13} color={active ? '#fff' : (color ?? t.textMuted)} /> : null}
      <Text style={[styles.chipText, { color: active ? '#fff' : t.text }]}>{label}</Text>
    </Pressable>
  );
}

export function Empty({ icon, title, text }: { icon: IconName; title: string; text?: string }) {
  const { t } = useTheme();
  return (
    <View style={styles.empty}>
      <Icon name={icon} size={26} color={t.textFaint} />
      <Text style={[styles.emptyTitle, { color: t.textMuted }]}>{title}</Text>
      {text ? <Text style={[styles.emptyText, { color: t.textFaint }]}>{text}</Text> : null}
    </View>
  );
}

export function Row({ icon, iconColor, label, value, onPress, right, destructive, last }: {
  icon?: IconName; iconColor?: string; label: string; value?: string | null; onPress?: () => void; right?: ReactNode; destructive?: boolean; last?: boolean;
}) {
  const { t } = useTheme();
  return (
    <Pressable onPress={onPress} disabled={!onPress} style={({ pressed }) => [styles.row, { backgroundColor: pressed ? t.surface : 'transparent' }]}>
      {icon ? <View style={[styles.rowIcon, { backgroundColor: (iconColor ?? t.textMuted) + '22' }]}><Icon name={icon} size={15} color={iconColor ?? t.textMuted} /></View> : null}
      <View style={[styles.rowBody, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border }]}>
        <Text style={[styles.rowLabel, { color: destructive ? t.danger : t.text }]} numberOfLines={1}>{label}</Text>
        {value ? <Text style={[styles.rowValue, { color: t.textMuted }]} numberOfLines={1}>{value}</Text> : null}
        {right}
        {onPress && !right ? <Icon name="chevronRight" size={13} color={t.textFaint} /> : null}
      </View>
    </Pressable>
  );
}

export function Button({ label, onPress, icon, kind = 'primary', disabled, loading, style }: {
  label: string; onPress: () => void; icon?: IconName; kind?: 'primary' | 'secondary' | 'danger'; disabled?: boolean; loading?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const { t } = useTheme();
  const bg = kind === 'primary' ? t.accent : kind === 'danger' ? t.danger + '1A' : t.surface;
  const fg = kind === 'primary' ? t.accentText : kind === 'danger' ? t.danger : t.text;
  return (
    <Pressable onPress={onPress} disabled={disabled || loading} style={({ pressed }) => [styles.button, { backgroundColor: bg, opacity: disabled ? 0.5 : pressed ? 0.8 : 1 }, style]}>
      {loading ? <ActivityIndicator color={fg} size="small" /> : icon ? <Icon name={icon} size={15} color={fg} /> : null}
      <Text style={[styles.buttonText, { color: fg }]}>{label}</Text>
    </Pressable>
  );
}

export const styles = StyleSheet.create({
  topRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingTop: 4, gap: 8, minHeight: 36 },
  title: { fontSize: 34, fontWeight: '800', letterSpacing: -0.8, paddingHorizontal: 8, paddingTop: 2, paddingBottom: 14 },
  subtitle: { flex: 1, fontSize: 14, fontWeight: '600' },
  titleRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headerBtn: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  toggle: { width: 50, height: 30, borderRadius: 15, justifyContent: 'center' },
  knob: { width: 26, height: 26, borderRadius: 13, backgroundColor: '#fff', shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 2, shadowOffset: { width: 0, height: 1 }, elevation: 2 },
  syncBadge: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 10, minWidth: 26, height: 26, borderRadius: 13 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  syncText: { fontSize: 11, fontWeight: '600' },
  card: { borderRadius: radius.window, marginBottom: 12, overflow: 'hidden' },
  section: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  sectionTitle: { fontSize: 15, fontWeight: '700', letterSpacing: -0.2 },
  sectionCount: { fontSize: 14, fontWeight: '600' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 7, paddingVertical: 2, borderRadius: radius.pill, maxWidth: 140 },
  pillText: { fontSize: 11, fontWeight: '600' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, height: 30, borderRadius: 15 },
  chipText: { fontSize: 13, fontWeight: '600' },
  empty: { alignItems: 'center', paddingVertical: 28, paddingHorizontal: 24, gap: 6 },
  emptyTitle: { fontSize: 15, fontWeight: '600' },
  emptyText: { fontSize: 13, textAlign: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', paddingLeft: 14, minHeight: 48 },
  rowIcon: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  rowBody: { flex: 1, flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch', gap: 8, paddingRight: 14 },
  rowLabel: { fontSize: 16, flex: 1 },
  rowValue: { fontSize: 15, maxWidth: '55%' },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, height: 48, borderRadius: 14, paddingHorizontal: 18 },
  buttonText: { fontSize: 16, fontWeight: '700' },
});

/** On/off switch drawn in RN. The native UISwitch on iOS 26 is larger than the size RN lays out for it,
 *  so it rendered off-centre in rows; this one has a fixed box and always sits where flexbox puts it. */
export function Toggle({ value, onValueChange, disabled, style }: { value: boolean; onValueChange: (v: boolean) => void; disabled?: boolean; style?: StyleProp<ViewStyle> }) {
  const { t } = useTheme();
  const anim = useRef(new Animated.Value(value ? 1 : 0)).current;
  useEffect(() => { Animated.spring(anim, { toValue: value ? 1 : 0, useNativeDriver: false, speed: 22, bounciness: 4 }).start(); }, [value]);
  const bg = anim.interpolate({ inputRange: [0, 1], outputRange: [t.border, t.accent] });
  const x = anim.interpolate({ inputRange: [0, 1], outputRange: [2, 22] });
  return (
    <Pressable onPress={() => onValueChange(!value)} disabled={disabled} hitSlop={8} accessibilityRole="switch" accessibilityState={{ checked: value, disabled }}
      style={[{ opacity: disabled ? 0.45 : 1 }, style]}>
      <Animated.View style={[styles.toggle, { backgroundColor: bg }]}>
        <Animated.View style={[styles.knob, { transform: [{ translateX: x }] }]} />
      </Animated.View>
    </Pressable>
  );
}

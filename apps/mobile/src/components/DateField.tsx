// Native date/time pickers: compact inline pills on iOS, dialogs on Android.
import { Platform, Pressable, Text } from 'react-native';
import RNDateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { dayLabel } from '@talos/ui';
import { useTheme } from '@/lib/theme';
import { hhmm, ymdLocal } from '@/lib/dates';

export function DateField({ value, mode, onChange }: { value: Date; mode: 'date' | 'time'; onChange: (d: Date) => void }) {
  const { t, scheme } = useTheme();
  if (Platform.OS === 'ios') {
    return <RNDateTimePicker value={value} mode={mode} display="compact" locale="pt-BR" accentColor={t.accent} themeVariant={scheme}
      onValueChange={(_e, d) => d && onChange(d)} />;
  }
  return (
    <Pressable onPress={() => DateTimePickerAndroid.open({ value, mode, is24Hour: true, onValueChange: (_e, d) => d && onChange(d) })}
      style={{ backgroundColor: t.surface, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 }}>
      <Text style={{ color: t.text, fontSize: 15 }}>{mode === 'date' ? dayLabel(ymdLocal(value)) : hhmm(value)}</Text>
    </Pressable>
  );
}

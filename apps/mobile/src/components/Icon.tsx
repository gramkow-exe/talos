// SF Symbols on iOS (expo-symbols), Ionicons elsewhere.
import { Platform, type ColorValue, type StyleProp, type ViewStyle } from 'react-native';
import { SymbolView } from 'expo-symbols';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps } from 'react';

type Ion = ComponentProps<typeof Ionicons>['name'];
const MAP = {
  sun: ['sun.max.fill', 'sunny'],
  upcoming: ['calendar.badge.clock', 'time-outline'],
  calendar: ['calendar', 'calendar-outline'],
  list: ['checklist', 'list'],
  inbox: ['tray.fill', 'file-tray'],
  note: ['note.text', 'document-text-outline'],
  search: ['magnifyingglass', 'search'],
  bolt: ['bolt.fill', 'flash'],
  gear: ['gearshape.fill', 'settings-sharp'],
  plus: ['plus', 'add'],
  mic: ['mic.fill', 'mic'],
  stop: ['stop.fill', 'stop'],
  play: ['play.fill', 'play'],
  pause: ['pause.fill', 'pause'],
  check: ['checkmark', 'checkmark'],
  close: ['xmark', 'close'],
  chevronRight: ['chevron.right', 'chevron-forward'],
  chevronLeft: ['chevron.left', 'chevron-back'],
  chevronDown: ['chevron.down', 'chevron-down'],
  flag: ['flag.fill', 'flag'],
  bell: ['bell.fill', 'notifications'],
  repeat: ['repeat', 'repeat'],
  tag: ['tag.fill', 'pricetag'],
  trash: ['trash', 'trash-outline'],
  folder: ['folder.fill', 'folder'],
  folderOpen: ['folder', 'folder-open-outline'],
  video: ['video.fill', 'videocam'],
  location: ['mappin.and.ellipse', 'location-outline'],
  clock: ['clock', 'time-outline'],
  pin: ['pin.fill', 'pin'],
  sync: ['arrow.triangle.2.circlepath', 'sync'],
  cloudOff: ['icloud.slash', 'cloud-offline-outline'],
  warning: ['exclamationmark.triangle.fill', 'warning'],
  qr: ['qrcode.viewfinder', 'qr-code-outline'],
  link: ['link', 'link'],
  keyboard: ['keyboard', 'keypad-outline'],
  laptop: ['laptopcomputer', 'laptop-outline'],
  sparkles: ['sparkles', 'sparkles'],
  flow: ['point.3.connected.trianglepath.dotted', 'git-network-outline'],
  person: ['person.crop.circle', 'person-circle-outline'],
  textformat: ['textformat', 'text'],
  indent: ['increase.indent', 'arrow-forward'],
  outdent: ['decrease.indent', 'arrow-back'],
  bullet: ['list.bullet', 'list'],
  numbered: ['list.number', 'list'],
  checkbox: ['checkmark.square', 'checkbox-outline'],
  quote: ['text.quote', 'chatbox-ellipses-outline'],
  code: ['chevron.left.forwardslash.chevron.right', 'code-slash'],
  divider: ['minus', 'remove'],
  heading: ['textformat.size', 'text'],
  waveform: ['waveform', 'pulse'],
  photo: ['photo', 'image-outline'],
  ellipsis: ['ellipsis.circle', 'ellipsis-horizontal-circle'],
  arrowUp: ['arrow.up.circle.fill', 'arrow-up-circle'],
  subtask: ['arrow.turn.down.right', 'return-down-forward'],
  hand: ['hand.raised.fill', 'hand-left'],
  doc: ['doc.text', 'document-outline'],
  moon: ['moon.fill', 'moon'],
} satisfies Record<string, [string, Ion]>;

export type IconName = keyof typeof MAP;

export function Icon({ name, size = 18, color, style, weight }: { name: IconName; size?: number; color: ColorValue; style?: StyleProp<ViewStyle>; weight?: 'regular' | 'medium' | 'semibold' | 'bold' }) {
  const [sf, ion] = MAP[name];
  const fallback = <Ionicons name={ion as Ion} size={size} color={color as string} style={style as any} />;
  if (Platform.OS !== 'ios') return fallback;
  return <SymbolView name={sf as any} size={size} tintColor={color} weight={weight ?? 'medium'} style={[{ width: size, height: size }, style]} fallback={fallback} />;
}

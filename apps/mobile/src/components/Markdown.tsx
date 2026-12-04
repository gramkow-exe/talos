// Read-only Markdown (run results), parsed with the same converter the notes use.
import { StyleSheet, Text, View } from 'react-native';
import { markdownToBlocks } from '@talos/core';
import { flatten, type B } from '@/lib/blocks';
import { useTheme } from '@/lib/theme';
import { Platform } from 'react-native';

function Inline({ text, style }: { text: string; style: any }) {
  const { t } = useTheme();
  // **bold**, *italic*, `code`, [label](url)
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g).filter(Boolean);
  return (
    <Text selectable style={style}>
      {parts.map((p, i) => {
        if (/^\*\*.+\*\*$/.test(p)) return <Text key={i} style={{ fontWeight: '700' }}>{p.slice(2, -2)}</Text>;
        if (/^`.+`$/.test(p)) return <Text key={i} style={{ fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', backgroundColor: t.surface, fontSize: 14 }}>{p.slice(1, -1)}</Text>;
        if (/^\*.+\*$/.test(p)) return <Text key={i} style={{ fontStyle: 'italic' }}>{p.slice(1, -1)}</Text>;
        const l = p.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
        if (l) return <Text key={i} style={{ color: t.accent }}>{l[1]}</Text>;
        return p;
      })}
    </Text>
  );
}

export function Markdown({ text }: { text: string }) {
  const { t } = useTheme();
  const { blocks, tasks } = markdownToBlocks(text);
  const done = new Map(tasks.map((x) => [x.blockId, x]));
  const rows = flatten(blocks.map((b) => ({ id: b.id, note_id: '', parent_id: b.parentId, ord: b.ord, type: b.type, content: JSON.stringify(b.content), ref_type: null, ref_id: null }) as B));
  return (
    <View style={{ gap: 6 }}>
      {rows.map(({ b, depth, num }) => {
        const c = JSON.parse(b.content);
        const base = [styles.p, { color: t.text, marginLeft: depth * 18 }];
        switch (b.type) {
          case 'heading': return <Inline key={b.id} text={c.text} style={[base, { fontSize: c.level === 1 ? 22 : 18, fontWeight: '700', marginTop: 6 }]} />;
          case 'bullet': return <View key={b.id} style={[styles.li, { marginLeft: depth * 18 }]}><Text style={{ color: t.textMuted, width: 16 }}>•</Text><Inline text={c.text} style={[styles.p, { color: t.text, flex: 1 }]} /></View>;
          case 'numbered': return <View key={b.id} style={[styles.li, { marginLeft: depth * 18 }]}><Text style={{ color: t.textMuted, width: 22 }}>{num}.</Text><Inline text={c.text} style={[styles.p, { color: t.text, flex: 1 }]} /></View>;
          case 'task': { const x = done.get(b.id); return <View key={b.id} style={[styles.li, { marginLeft: depth * 18 }]}><Text style={{ color: x?.done ? t.success : t.textMuted, width: 22 }}>{x?.done ? '☑' : '☐'}</Text><Inline text={x?.text ?? ''} style={[styles.p, { color: t.text, flex: 1 }]} /></View>; }
          case 'quote': return <View key={b.id} style={{ borderLeftWidth: 3, borderLeftColor: t.border, paddingLeft: 10 }}><Inline text={c.text} style={[styles.p, { color: t.textMuted }]} /></View>;
          case 'code': return <Text key={b.id} selectable style={[styles.code, { color: t.text, backgroundColor: t.surface }]}>{c.text}</Text>;
          case 'divider': return <View key={b.id} style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.border, marginVertical: 8 }} />;
          default: return c.text ? <Inline key={b.id} text={c.text} style={base} /> : null;
        }
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  p: { fontSize: 15, lineHeight: 22 },
  li: { flexDirection: 'row' },
  code: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 13, padding: 10, borderRadius: 10 },
});

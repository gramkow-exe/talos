import { marked } from 'marked';
import { useMemo } from 'react';

marked.setOptions({ gfm: true, breaks: true });
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** Renders agent output Markdown, including the rich blocks (```kpi / ```chart / ```table JSON) the v1 app drew natively. */
export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => {
    const renderer = new marked.Renderer();
    const code = renderer.code.bind(renderer);
    renderer.code = (t: any) => {
      const lang = (t.lang ?? '').toLowerCase();
      if (lang === 'kpi' || lang === 'kpis') {
        try { const d = JSON.parse(t.text); const items = Array.isArray(d) ? d : d.items ?? [d]; return `<div class="kpis">${items.map((k: any) => `<div class="kpi"><div class="v">${esc(String(k.value ?? ''))}</div><div class="l">${esc(String(k.label ?? ''))}${k.delta ? ` · ${esc(String(k.delta))}` : ''}</div></div>`).join('')}</div>`; } catch { /* fallthrough */ }
      }
      if (lang === 'chart') {
        try {
          const d = JSON.parse(t.text); const pts: { label: string; value: number }[] = d.data ?? d.points ?? [];
          const max = Math.max(1, ...pts.map((p) => Number(p.value) || 0));
          return `<div class="mini-card" style="margin:.6em 0">${d.title ? `<b>${esc(d.title)}</b>` : ''}<div style="display:flex;align-items:flex-end;gap:6px;height:120px;margin-top:8px">${pts.map((p) => `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px"><div title="${esc(String(p.value))}" style="width:100%;background:var(--accent);border-radius:5px 5px 2px 2px;height:${(Number(p.value) / max) * 96}px"></div><span class="faint" style="font-size:10px">${esc(String(p.label))}</span></div>`).join('')}</div></div>`;
        } catch { /* fallthrough */ }
      }
      if (lang === 'table') {
        try { const d = JSON.parse(t.text); const cols: string[] = d.columns ?? Object.keys(d.rows?.[0] ?? {}); return `<table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${(d.rows ?? []).map((r: any) => `<tr>${cols.map((c, i) => `<td>${esc(String(Array.isArray(r) ? r[i] : r[c] ?? ''))}</td>`).join('')}</tr>`).join('')}</tbody></table>`; } catch { /* fallthrough */ }
      }
      return code(t);
    };
    return marked.parse(text ?? '', { renderer, async: false }) as string;
  }, [text]);
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />;
}

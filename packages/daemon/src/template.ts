// {{ path.to.value }} templating. A string that is exactly one expression returns the raw value
// (object/number/etc.), otherwise values are stringified into the text.
// Paths: trigger.*, input.*, steps.<node name or id>.*, vars.*, item, index, env.*, run.*, now

export type TemplateScope = Record<string, any>;

const EXPR = /\{\{\s*([^{}]+?)\s*\}\}/g;

export function getPath(obj: any, path: string): any {
  const parts = path.replace(/\[(\w+|"[^"]*"|'[^']*')\]/g, '.$1').split('.').filter(Boolean)
    .map((p) => p.replace(/^["']|["']$/g, ''));
  let cur = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined;
    if (typeof cur === 'string' && (cur.startsWith('{') || cur.startsWith('['))) {
      try { cur = JSON.parse(cur); } catch { /* keep string */ }
    }
    cur = cur[part];
  }
  return cur;
}

function resolveExpr(expr: string, scope: TemplateScope): any {
  // Fallback operator: {{ a.b || "default" }}
  const alts = expr.split('||').map((s) => s.trim());
  for (const alt of alts) {
    if (/^["'].*["']$/.test(alt)) return alt.slice(1, -1);
    if (/^-?\d+(\.\d+)?$/.test(alt)) return Number(alt);
    if (alt === 'now') return new Date().toISOString();
    if (alt === 'today') return new Date().toISOString().slice(0, 10);
    const v = getPath(scope, alt);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

function stringify(v: any): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') return JSON.stringify(v, null, 2);
  return String(v);
}

export function renderString(s: string, scope: TemplateScope): any {
  const whole = s.match(/^\s*\{\{\s*([^{}]+?)\s*\}\}\s*$/);
  if (whole) return resolveExpr(whole[1], scope);
  return s.replace(EXPR, (_, expr) => stringify(resolveExpr(expr, scope)));
}

/** Deep-render every string inside a config object. */
export function render<T>(value: T, scope: TemplateScope): T {
  if (typeof value === 'string') return renderString(value, scope);
  if (Array.isArray(value)) return value.map((v) => render(v, scope)) as T;
  if (value && typeof value === 'object') {
    const out: any = {};
    for (const [k, v] of Object.entries(value)) out[k] = render(v, scope);
    return out;
  }
  return value;
}

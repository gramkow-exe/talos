import type { NodeDef } from './types.ts';
import type { FlowNode } from '../types.ts';
import { triggerNodes } from './triggers.ts';
import { aiNodes } from './ai.ts';
import { httpNodes } from './http.ts';
import { systemNodes } from './system.ts';
import { logicNodes } from './logic.ts';
import { humanNodes } from './human.ts';
import { browserNodes } from './browser.ts';
import { outputNodes } from './output.ts';
import { brainNodes } from './brain.ts';

export const NODE_DEFS: NodeDef[] = [
  ...triggerNodes, ...aiNodes, ...browserNodes, ...httpNodes, ...systemNodes, ...brainNodes, ...logicNodes, ...humanNodes, ...outputNodes,
];
const byType = new Map(NODE_DEFS.map((d) => [d.type, d]));

export const getNodeDef = (type: string) => byType.get(type);

/** Output ports for a node instance (Switch has config-driven ports). */
export function portsFor(def: NodeDef | undefined, node: FlowNode): string[] {
  if (!def) return ['out'];
  if (def.dynamicOutputs) {
    const v = node.config?.[def.dynamicOutputs.field];
    const list = Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];
    return [...list, ...(def.dynamicOutputs.extra ?? [])];
  }
  return def.outputs;
}

/** Serializable catalog for the Mac app (no functions). */
export function nodeCatalog() {
  return NODE_DEFS.map(({ run, ...d }) => d);
}

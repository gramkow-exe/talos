// Agents are their own entity in v2: triggers → (approval?) → one AI step → outputs.
// The engine still runs graphs, so an agent is compiled to nodes/edges right before running.
export interface FlowNode { id: string; type: string; name: string; position: { x: number; y: number }; config: Record<string, any>; disabled?: boolean }
export interface FlowEdge { id: string; from: string; fromPort: string; to: string }

export interface AgentDef {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  prompt: string;
  ai: FlowNode;          // the AI node; its config.prompt is ignored in favour of `prompt`
  triggers: FlowNode[];
  approval: FlowNode | null;
  outputs: FlowNode[];
  settings: Record<string, any>;
}

export const AGENT_OUTPUT_TYPES = ['human.notify', 'human.result', 'system.file', 'output.slack', 'output.email'];

/** Same rule as the v1 Mac app (AgentEditor.swift `AgentShape.from`): null when it isn't a plain agent. */
export function agentShape(nodes: FlowNode[]): Pick<AgentDef, 'ai' | 'triggers' | 'approval' | 'outputs'> | null {
  const ais = nodes.filter((n) => n.type.startsWith('ai.'));
  if (ais.length !== 1) return null;
  const approvals = nodes.filter((n) => n.type === 'human.approval');
  if (approvals.length > 1) return null;
  const triggers: FlowNode[] = [], outputs: FlowNode[] = [];
  for (const n of nodes) {
    if (n.id === ais[0].id || n.type === 'human.approval') continue;
    if (n.type.startsWith('trigger.')) triggers.push(n);
    else if (AGENT_OUTPUT_TYPES.includes(n.type)) outputs.push(n);
    else return null;
  }
  return { ai: ais[0], triggers, approval: approvals[0] ?? null, outputs };
}

/** Agent → runnable graph (layout mirrors AgentShape.apply in the v1 app). */
export function compileAgent(a: AgentDef): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const edge = (x: FlowNode, y: FlowNode) => edges.push({ id: `e_${x.id}_${y.id}`, from: x.id, fromPort: 'out', to: y.id });
  const midY = 220;
  a.triggers.forEach((t, i) => nodes.push({ ...t, position: { x: 60, y: midY + (i - (a.triggers.length - 1) / 2) * 130 } }));
  let x = 360;
  const ai: FlowNode = { ...a.ai, config: { ...a.ai.config, prompt: a.prompt }, position: { x: 0, y: midY } };
  let head: FlowNode[] = nodes.slice();
  if (a.approval) {
    const ap = { ...a.approval, position: { x, y: midY } };
    nodes.push(ap); head.forEach((t) => edge(t, ap)); head = [ap]; x += 300;
  }
  ai.position.x = x; nodes.push(ai); head.forEach((t) => edge(t, ai)); x += 300;
  a.outputs.forEach((o, i) => {
    const on = { ...o, position: { x, y: midY + (i - (a.outputs.length - 1) / 2) * 130 } };
    nodes.push(on); edge(ai, on);
  });
  return { nodes, edges };
}

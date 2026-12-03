import type { Approval, ApprovalKind, Config, FieldDef, Flow, FlowNode, Integration, NodeCategory, Run, Skill } from '../types.ts';
import type { TemplateScope } from '../template.ts';

export interface HumanRequest {
  title: string;
  message: string;
  fields?: FieldDef[];
  expiresAt?: string | null;
  blocking: boolean;
}

export interface NodeServices {
  requestHuman(kind: ApprovalKind, req: HumanRequest): Promise<Approval>;
  notify(title: string, message: string, sound?: boolean): void;
  integration(id: string | undefined, expectedTypes?: string[]): Promise<{ integration: Integration; secrets: Record<string, string> }>;
  skill(id: string | undefined): Skill | null;
  artifactPath(name: string): string;
  brain?: NoteReader;
}

export interface NodeContext {
  run: Run;
  flow: Flow;
  node: FlowNode;
  stepKey: string;
  input: any;
  config: Config;      // rendered with templates
  rawConfig: Config;   // as saved
  scope: TemplateScope;
  vars: Record<string, any>;
  signal: AbortSignal;
  log(text: string): void;
  services: NodeServices;
}

export interface NodeResult {
  output: any;
  ports?: string[];   // activated output ports; defaults to the first declared output
}

export interface NodeDef {
  type: string;
  category: NodeCategory;
  label: string;
  description: string;
  icon: string;               // SF Symbol name for the Mac app
  inputs: boolean;            // has an input port
  outputs: string[];          // output port names
  dynamicOutputs?: { field: string; extra?: string[] }; // ports = config[field] (+ extra)
  fields: FieldDef[];
  noTimeout?: boolean;        // human nodes wait as long as needed
  run?: (ctx: NodeContext) => Promise<NodeResult>;
}

/** Fields every non-trigger node gets (rendered in an "Avançado" section). */
export const COMMON_FIELDS: FieldDef[] = [
  { key: 'timeoutSec', label: 'Timeout (s)', type: 'number', help: 'Vazio = padrão do fluxo' },
  { key: 'retryMax', label: 'Tentativas extras', type: 'number', help: 'Vazio = padrão do fluxo' },
  { key: 'continueOnError', label: 'Continuar em caso de erro', type: 'boolean', default: false },
];

/** What brain.* nodes and AI "notas de contexto" need from the notes store (v1 BrainStore or v2 BrainV2). */
export interface NoteReader { findNoteByTitle(title: string): { id: string; title: string; body: string } | null }

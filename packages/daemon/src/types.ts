// Shared domain types for the Talos daemon.
// The Mac app mirrors these as Codable structs (apps/mac/Sources/Talos/Models.swift).

export type JSONValue = string | number | boolean | null | JSONValue[] | { [k: string]: JSONValue };
export type Config = Record<string, any>;

export interface Position { x: number; y: number }

export interface FlowNode {
  id: string;
  type: string;
  name: string;
  position: Position;
  config: Config;
  disabled?: boolean;
}

export interface FlowEdge {
  id: string;
  from: string;
  fromPort: string;
  to: string;
}

export interface RetryPolicy { max: number; backoffSec: number }

export interface FlowSettings {
  concurrency: number;      // max simultaneous runs of this flow
  timeoutSec: number;       // default per-node timeout
  retry: RetryPolicy;       // default per-node retry
  resumeOnBoot: boolean;    // resume interrupted runs when the daemon restarts
  notifyOn: 'never' | 'error' | 'always';
  resultMode: 'popup' | 'inbox';   // on completion: open the result window, or just keep it in "Pendentes"
}

export interface Flow {
  id: string;
  name: string;
  description: string;
  kind: 'bot' | 'flow';
  enabled: boolean;
  nodes: FlowNode[];
  edges: FlowEdge[];
  settings: FlowSettings;
  createdAt: string;
  updatedAt: string;
}

export type RunStatus = 'queued' | 'running' | 'waiting' | 'success' | 'error' | 'cancelled' | 'interrupted';
export type StepStatus = 'running' | 'success' | 'error' | 'skipped' | 'waiting';

export interface TriggerInfo {
  nodeId: string | null;
  type: string;
  payload: any;
  catchUp?: boolean;
  scheduledFor?: string;
  test?: boolean;     // started with "Executar agora" using an example/edited payload
}

export interface Run {
  id: string;
  flowId: string;
  flowName: string;
  status: RunStatus;
  trigger: TriggerInfo;
  output: any;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  attempt: number;
  seenAt: string | null;     // null = finished result not seen yet (shows in "Pendentes")
  editedResult: string | null; // user's edited version of the result (Markdown); null = show the original
  editedAt: string | null;
}

export interface RunStep {
  id: string;
  runId: string;
  nodeId: string;
  nodeName: string;
  nodeType: string;
  stepKey: string;          // nodeId + loop iteration path, used for durable resume
  status: StepStatus;
  input: any;
  output: any;
  ports?: string[];
  log: string;
  error: string | null;
  attempt: number;
  startedAt: string;
  finishedAt: string | null;
}

export type ApprovalKind = 'approval' | 'form' | 'result';

export interface Approval {
  id: string;
  runId: string;
  flowId: string;
  nodeId: string;
  stepKey: string;
  kind: ApprovalKind;
  title: string;
  message: string;
  fields: FieldDef[];
  status: 'pending' | 'approved' | 'rejected' | 'submitted' | 'dismissed' | 'expired';
  response: any;
  createdAt: string;
  respondedAt: string | null;
  expiresAt: string | null;
}

export interface Integration {
  id: string;
  type: string;
  name: string;
  config: Config;
  secrets: string[];        // keys of secret fields that have a value in the Keychain
  status: 'unknown' | 'ok' | 'error' | 'missing_secret';
  info: string;
  checkedAt: string | null;
  createdAt: string;
}

export interface Attachment { name: string; path: string; size: number; kind: 'image' | 'pdf' | 'text' | 'other' }

export interface Chat {
  id: string;
  title: string;
  agent: 'claude_code' | 'cursor_agent' | 'grok';
  integrationId: string | null;
  model: string | null;
  cwd: string | null;
  mode: 'read' | 'edit' | 'full';
  skillId: string | null;
  sessionId: string | null;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  lastMessage?: string;
  running?: boolean;
}

export interface ChatMessage {
  id: string;
  chatId: string;
  role: 'user' | 'assistant';
  content: string;
  attachments: Attachment[];
  status: 'streaming' | 'done' | 'error' | 'cancelled';
  error: string | null;
  meta: Record<string, any>;
  createdAt: string;
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  instructions: string;
  createdAt: string;
  updatedAt: string;
}

// ---- Field schema used to render forms in the Mac app ----
export type FieldType =
  | 'string' | 'text' | 'number' | 'boolean' | 'select' | 'json' | 'code'
  | 'integration' | 'skill' | 'flow' | 'keyvalue' | 'cron' | 'secret' | 'path' | 'list';

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  default?: any;
  options?: { value: string; label: string }[];
  placeholder?: string;
  help?: string;
  integrationTypes?: string[]; // for type=integration
  secret?: boolean;
}

export type NodeCategory = 'trigger' | 'ai' | 'browser' | 'http' | 'system' | 'logic' | 'human' | 'output';

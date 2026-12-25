// What the server and the app agree on.

export type Kind = 'summary' | 'release';

/** Exactly what will be executed. Flat on purpose, so every field can be shown. */
export type Action = Record<string, string | number>;

export type EventBody =
  | { type: 'started'; title: string }
  | { type: 'text'; text: string }
  /** Agent output. The app must treat `block` as untrusted. */
  | { type: 'block'; block: unknown }
  | { type: 'approval_requested'; approvalId: string; action: Action; hash: string; expiresAt: number }
  | { type: 'decided'; approvalId: string; decision: Decision }
  | { type: 'executed'; approvalId: string; hash: string; receipt: string }
  | { type: 'expired'; approvalId: string }
  | { type: 'done' };

/** `seq` starts at 1 in every task and has no holes. */
export type TaskEvent = EventBody & { seq: number };

export type Decision = 'approved' | 'rejected';

export type Refusal = 'changed' | 'expired' | 'decided' | 'unknown';

export type TaskState = 'running' | 'awaiting_approval' | 'executed' | 'rejected' | 'expired' | 'done';

/** The text that is hashed: the same action always gives the same string. */
export const canonical = (action: Action) =>
  JSON.stringify(Object.keys(action).sort().map((key) => [key, action[key]]));

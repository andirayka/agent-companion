// What the screen shows, built from the event log. Pure, so it can be tested without a device.
import type { Action, TaskEvent } from '../protocol.ts';

/** The only things agent output can become. Nothing here opens or runs anything. */
export type Block =
  | { kind: 'step'; label: string }
  | { kind: 'code'; code: string }
  | { kind: 'link'; label: string; url: string }
  | { kind: 'unsupported'; type: string };

export type Part = { kind: 'text'; text: string } | Block;

export type Approval = {
  id: string;
  action: unknown;
  hash: string;
  expiresAt: number;
  /** It replaced an action that was still waiting, so the user must look again. */
  changed: boolean;
  outcome: 'pending' | 'approved' | 'rejected' | 'expired' | 'executed';
  receipt?: string;
};

export type View = {
  lastSeq: number;
  title: string;
  parts: Part[];
  approval: Approval | null;
  done: boolean;
};

export const emptyView: View = { lastSeq: 0, title: '', parts: [], approval: null, done: false };

const HIDDEN = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u2028-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

/** Invisible and text-reordering characters are printed as their code, never obeyed. */
export const visible = (text: string) =>
  text.replace(HIDDEN, (c) => `⟨U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`);

export function readBlock(raw: unknown): Block {
  const block = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const str = (key: string) => {
    const value = block[key];
    return typeof value === 'string' && value.length <= 2000 ? visible(value) : null;
  };
  const type = str('type');
  if (type === 'step' && str('label') !== null) return { kind: 'step', label: str('label')! };
  if (type === 'code' && str('code') !== null) return { kind: 'code', code: str('code')! };
  if (type === 'link' && str('label') !== null && str('url') !== null) {
    return { kind: 'link', label: str('label')!, url: str('url')! };
  }
  return { kind: 'unsupported', type: (type ?? 'unknown').slice(0, 40) };
}

/**
 * Every field of an action, ready to show. `null` if any part of it cannot be shown,
 * and then it must not be approved: the hash covers the whole action.
 */
export function readAction(action: unknown): [string, string][] | null {
  if (typeof action !== 'object' || action === null || Array.isArray(action)) return null;
  const entries = Object.entries(action as Action);
  if (entries.length === 0 || entries.length > 12) return null;
  const fields: [string, string][] = [];
  for (const [key, value] of entries) {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    if (String(value).length > 2000) return null;
    fields.push([visible(key), visible(String(value))]);
  }
  return fields;
}

function apply(view: View, event: TaskEvent): View {
  const next = { ...view, lastSeq: event.seq };
  const approval = view.approval;
  const settle = (approvalId: string, patch: Partial<Approval>) =>
    approval?.id === approvalId ? { ...next, approval: { ...approval, ...patch } } : next;

  switch (event.type) {
    case 'started':
      return { ...next, title: visible(event.title) };
    case 'text': {
      const last = view.parts.at(-1);
      const text = visible(event.text);
      return {
        ...next,
        parts:
          last?.kind === 'text'
            ? [...view.parts.slice(0, -1), { kind: 'text', text: last.text + text }]
            : [...view.parts, { kind: 'text', text }],
      };
    }
    case 'block':
      return { ...next, parts: [...view.parts, readBlock(event.block)] };
    case 'approval_requested':
      return {
        ...next,
        approval: {
          id: event.approvalId,
          action: event.action,
          hash: event.hash,
          expiresAt: event.expiresAt,
          changed: approval?.outcome === 'pending',
          outcome: 'pending',
        },
      };
    case 'decided':
      return settle(event.approvalId, { outcome: event.decision });
    case 'executed':
      return settle(event.approvalId, { outcome: 'executed', receipt: event.receipt });
    case 'expired':
      return { ...settle(event.approvalId, { outcome: 'expired' }), done: true };
    case 'done':
      return { ...next, done: true };
    default:
      return next; // A newer server. Keep the sequence, show nothing.
  }
}

export const applyEvents = (view: View, events: TaskEvent[]) => events.reduce(apply, view);

// Sends the user's decision, bound to a hash of the action they were shown.
import { canonical } from '../protocol.ts';
import type { Action, Decision, Refusal } from '../protocol.ts';
import { readAction } from './view.ts';
import type { Approval } from './view.ts';

export type DecisionResult =
  | { ok: true }
  | { ok: false; reason: Refusal | 'unreachable' | 'unreadable' };

type Deps = {
  sha256: (text: string) => Promise<string>;
  post: (body: { decision: Decision; hash: string }) => Promise<{ status: number; reason?: Refusal }>;
  wait: (ms: number) => Promise<unknown>;
};

export const ATTEMPTS = 5;

export async function decide(
  approval: Approval,
  decision: Decision,
  { sha256, post, wait }: Deps,
): Promise<DecisionResult> {
  let hash = approval.hash;
  if (decision === 'approved') {
    if (!readAction(approval.action)) return { ok: false, reason: 'unreadable' };
    // Hash what is on screen, not what the server says the hash is.
    hash = await sha256(canonical(approval.action as Action));
    if (hash !== approval.hash) return { ok: false, reason: 'changed' };
  }
  // A lost response does not say whether the server acted. Sending the same decision
  // again is safe: the server executes an approval at most once.
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const response = await post({ decision, hash });
      if (response.status === 200) return { ok: true };
      if (response.status < 500) return { ok: false, reason: response.reason ?? 'unknown' };
    } catch {
      // no response
    }
    if (attempt < ATTEMPTS) await wait(attempt * 300);
  }
  return { ok: false, reason: 'unreachable' };
}

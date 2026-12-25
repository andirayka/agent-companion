// The server owns every task as an append-only event log. State is read from the log,
// and an approved action is recorded in `executions` in the same transaction.
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { canonical } from '../src/protocol.ts';
import type { Action, Decision, EventBody, Kind, Refusal, TaskEvent, TaskState } from '../src/protocol.ts';

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export type DecisionOutcome =
  | { status: 200; duplicate: boolean }
  | { status: 404 | 409; reason: Refusal };

type Request = TaskEvent & { type: 'approval_requested' };

export class Tasks {
  private db: DatabaseSync;
  private now: () => number;
  /** Called after new events are committed. */
  onAppend: (taskId: string) => void = () => {};

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
    db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, kind TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (
        task_id TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (task_id, seq));
      CREATE TABLE IF NOT EXISTS executions (
        approval_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, hash TEXT NOT NULL, action TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS attempts (
        task_id TEXT NOT NULL, approval_id TEXT NOT NULL, decision TEXT NOT NULL, hash TEXT NOT NULL, result TEXT NOT NULL);
    `);
  }

  create(kind: Kind, title: string) {
    const id = randomUUID();
    this.db.prepare('INSERT INTO tasks VALUES (?, ?)').run(id, kind);
    this.append(id, { type: 'started', title });
    return id;
  }

  latest() {
    const row = this.db.prepare('SELECT id, kind FROM tasks ORDER BY rowid DESC LIMIT 1').get();
    return row ? { taskId: String(row.id), kind: row.kind as Kind } : null;
  }

  events(taskId: string, after = 0): TaskEvent[] {
    return this.db
      .prepare('SELECT seq, body FROM events WHERE task_id = ? AND seq > ? ORDER BY seq')
      .all(taskId, after)
      .map((row) => ({ ...JSON.parse(String(row.body)), seq: Number(row.seq) }));
  }

  private insert(taskId: string, body: EventBody) {
    this.db
      .prepare(
        `INSERT INTO events SELECT ?, COALESCE(MAX(seq), 0) + 1, ? FROM events WHERE task_id = ?`,
      )
      .run(taskId, JSON.stringify(body), taskId);
  }

  append(taskId: string, ...bodies: EventBody[]) {
    this.transaction(() => bodies.forEach((body) => this.insert(taskId, body)));
    this.onAppend(taskId);
  }

  private transaction(work: () => void) {
    this.db.exec('BEGIN');
    try {
      work();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Asking again while one is waiting replaces it: the old id can no longer be approved. */
  requestApproval(taskId: string, action: Action, ttlMs: number) {
    const approvalId = randomUUID();
    this.append(taskId, {
      type: 'approval_requested',
      approvalId,
      action,
      hash: sha256(canonical(action)),
      expiresAt: this.now() + ttlMs,
    });
    return approvalId;
  }

  pending(taskId: string): Request | null {
    const events = this.events(taskId);
    const request = events.findLast((e): e is Request => e.type === 'approval_requested');
    const settled = events.some(
      (e) => (e.type === 'decided' || e.type === 'expired') && e.approvalId === request?.approvalId,
    );
    return request && !settled ? request : null;
  }

  status(taskId: string): { state: TaskState; expiresInMs?: number } | null {
    const events = this.events(taskId);
    if (events.length === 0) return null;
    const types = new Set(events.map((e) => e.type));
    if (types.has('executed')) return { state: 'executed' };
    if (types.has('expired')) return { state: 'expired' };
    if (events.some((e) => e.type === 'decided' && e.decision === 'rejected')) return { state: 'rejected' };
    const request = this.pending(taskId);
    if (request) {
      const expiresInMs = request.expiresAt - this.now();
      return expiresInMs > 0 ? { state: 'awaiting_approval', expiresInMs } : { state: 'expired' };
    }
    return { state: types.has('done') ? 'done' : 'running' };
  }

  /** Writes `expired` to the log for an approval whose time has passed. */
  expire(taskId: string) {
    const request = this.pending(taskId);
    if (request && this.now() >= request.expiresAt) {
      this.append(taskId, { type: 'expired', approvalId: request.approvalId }, { type: 'done' });
    }
  }

  decide(taskId: string, approvalId: string, hash: string, decision: Decision): DecisionOutcome {
    const outcome = this.judge(taskId, approvalId, hash, decision);
    const result = outcome.status !== 200 ? outcome.reason : outcome.duplicate ? 'duplicate' : decision;
    this.db.prepare('INSERT INTO attempts VALUES (?, ?, ?, ?, ?)').run(taskId, approvalId, decision, hash, result);
    return outcome;
  }

  private judge(taskId: string, approvalId: string, hash: string, decision: Decision): DecisionOutcome {
    const events = this.events(taskId);
    const request = events.find(
      (e): e is Request => e.type === 'approval_requested' && e.approvalId === approvalId,
    );
    if (!request) return { status: 404, reason: 'unknown' };

    // A repeat of a decision already taken gets the same answer, even after expiry.
    const decided = events.find((e) => e.type === 'decided' && e.approvalId === approvalId);
    if (decided?.type === 'decided') {
      return decided.decision === decision && hash === request.hash
        ? { status: 200, duplicate: true }
        : { status: 409, reason: 'decided' };
    }
    const newest = events.findLast((e) => e.type === 'approval_requested');
    if (newest !== request || hash !== request.hash) return { status: 409, reason: 'changed' };
    if (this.now() >= request.expiresAt) {
      this.expire(taskId);
      return { status: 409, reason: 'expired' };
    }

    this.transaction(() => {
      this.insert(taskId, { type: 'decided', approvalId, decision });
      if (decision === 'approved') {
        // The stand-in for the side effect. One row per approval, ever.
        this.db
          .prepare('INSERT INTO executions VALUES (?, ?, ?, ?, ?)')
          .run(approvalId, taskId, hash, JSON.stringify(request.action), this.now());
        this.insert(taskId, {
          type: 'executed',
          approvalId,
          hash,
          receipt: 'Recorded by the stand-in server. No email was sent.',
        });
      }
      this.insert(taskId, { type: 'done' });
    });
    this.onAppend(taskId);
    return { status: 200, duplicate: false };
  }

  /** For the demo and its checks. */
  records() {
    return {
      executions: this.db.prepare('SELECT * FROM executions ORDER BY rowid').all(),
      attempts: this.db.prepare('SELECT * FROM attempts ORDER BY rowid').all(),
    };
  }
}

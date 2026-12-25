// The real client stream and decision code against the real server logic, through a
// network that repeats, skips, cuts and loses. The same seed always gives the same run.
// Reproduce one with: SEED=17 npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { sha256, Tasks } from '../server/tasks.ts';
import { canonical } from '../src/protocol.ts';
import type { Action, Decision, TaskEvent } from '../src/protocol.ts';
import { decide } from '../src/task/decide.ts';
import { GapError, TaskStream } from '../src/task/stream.ts';
import { applyEvents, emptyView } from '../src/task/view.ts';
import type { Approval } from '../src/task/view.ts';

const RUNS = 200;
const STEPS = 200;

function random(seed: number) {
  // mulberry32
  let a = seed;
  return (below: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
  };
}

async function run(seed: number, totals: Record<string, number>) {
  const pick = random(seed);
  const count = (name: string) => (totals[name] = (totals[name] ?? 0) + 1);
  const clock = { now: 0 };
  const tasks = new Tasks(new DatabaseSync(':memory:'), () => clock.now);

  /** What the user said yes to: approval id and the action that was on their screen. */
  const agreed = new Map<string, string>();
  let taskId = '';
  let stream: TaskStream;
  let cursor = 0; // how far the server has written to the current connection
  let seen: Approval | null = null; // an approval card the user looked at earlier

  const connect = () => (cursor = stream.resumeAfter);
  const openApp = () => {
    stream = new TaskStream(() => {}, { schedule: () => () => {} });
    connect();
  };
  const newTask = () => {
    taskId = tasks.create('release', 'Send it');
    seen = null;
    openApp();
    count('tasks');
  };
  const deliver = (events: TaskEvent[]) => {
    try {
      for (const event of events) stream.receive(event);
    } catch (error) {
      if (!(error instanceof GapError)) throw error;
      count('gaps');
      connect();
      return false;
    }
    return true;
  };
  const deliverNext = (n: number) => {
    const events = tasks.events(taskId, cursor).slice(0, n);
    if (deliver(events)) cursor += events.length;
  };

  async function tap(approval: Approval, decision: Decision) {
    if (decision === 'approved') agreed.set(approval.id, canonical(approval.action as Action));
    let ran = false;
    let crash: unknown;
    const result = await decide(approval, decision, {
      sha256: async (s) => sha256(s),
      wait: async () => {},
      post: async (body) => {
        clock.now += pick(5);
        if (pick(8) === 0) throw new Error((count('requests lost'), 'request lost'));
        const before = tasks.records().executions.length;
        let outcome;
        try {
          outcome = tasks.decide(taskId, approval.id, body.hash, body.decision);
        } catch (error) {
          throw (crash = error);
        }
        if (tasks.records().executions.length > before) ran = true;
        if (outcome.status === 200 && outcome.duplicate) count('duplicates refused to run again');
        if (pick(6) === 0) throw new Error((count('responses lost'), 'response lost'));
        return outcome.status === 200 ? { status: 200 } : outcome;
      },
    });
    // Checked out here: inside `post`, decide() would take any error for a lost response.
    if (crash) throw crash;
    if (ran) check.executed();
    if (!result.ok) count(`refused: ${result.reason}`);
  }

  const check = {
    /** At the moment something runs: it is the newest request, in time, and it was agreed to. */
    executed() {
      count('executed');
      const row = tasks.records().executions.at(-1)!;
      const newest = tasks.events(taskId).findLast((e) => e.type === 'approval_requested')!;
      assert.equal(row.approval_id, newest.approvalId, 'ran an action that had been replaced');
      assert.ok(Number(row.at) < newest.expiresAt, 'ran after expiry');
      assert.equal(
        canonical(JSON.parse(String(row.action))),
        agreed.get(String(row.approval_id)),
        'ran something the user did not approve',
      );
    },
    /** True at every moment. */
    screen() {
      const log = tasks.events(taskId);
      const upTo = log.filter((e) => e.seq <= stream.view.lastSeq);
      const serverText = upTo.map((e) => (e.type === 'text' ? e.text : '')).join('');
      const shown = stream.view.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('');
      assert.equal(shown, serverText, 'the text has a gap or a repeat');
      assert.deepEqual(stream.view, applyEvents(emptyView, upTo));
      const perTask = tasks.records().executions.filter((r) => r.task_id === taskId);
      assert.ok(perTask.length <= 1, 'a task ran its action twice');
    },
  };

  newTask();
  for (let step = 0; step < STEPS; step++) {
    const state = tasks.status(taskId)!.state;
    const live = state === 'running' || state === 'awaiting_approval';
    const roll = pick(100);
    const approval = stream!.view.approval;

    if (!live && pick(10) === 0) newTask();
    else if (roll < 18) {
      if (live) tasks.append(taskId, { type: 'text', text: `w${step} ` });
    } else if (roll < 22) {
      if (live) tasks.append(taskId, { type: 'block', block: { type: 'step', label: `${step}` } });
    } else if (roll < 30) {
      if (live && pick(2) === 0) {
        tasks.requestApproval(taskId, { tool: 'email.send', recipients: pick(1000) }, 20 + pick(200));
      }
    } else if (roll < 50) deliverNext(1 + pick(6));
    else if (roll < 56) {
      // the same events again
      deliver(tasks.events(taskId).slice(pick(cursor + 1), cursor));
    } else if (roll < 60) {
      // one event goes missing
      deliver(tasks.events(taskId, cursor + 1).slice(0, 2));
    } else if (roll < 66) {
      connect(); // connection cut: whatever was in flight is gone
      count('cuts');
    } else if (roll < 74) stream!.flush();
    else if (roll < 77) {
      openApp(); // app process killed and reopened
      count('app restarts');
    } else if (roll < 92) {
      if (approval) seen = approval;
      // Mostly what is on screen now, sometimes a card from earlier.
      const target = pick(4) === 0 ? seen : approval;
      if (target) {
        const decision = pick(5) === 0 ? 'rejected' : 'approved';
        await tap(target, decision);
        if (pick(4) === 0) await tap(target, decision); // tapped twice
      }
    } else if (roll < 96) clock.now += pick(60);
    else tasks.expire(taskId);
    check.screen();
  }

  connect();
  deliverNext(Infinity);
  stream!.flush();
  assert.deepEqual(stream!.view, applyEvents(emptyView, tasks.events(taskId)), 'did not converge');
}

test('random drops, repeats, restarts, taps and expiry', async () => {
  const totals: Record<string, number> = {};
  const seeds = process.env.SEED ? [Number(process.env.SEED)] : Array.from({ length: RUNS }, (_, i) => i + 1);
  for (const seed of seeds) {
    try {
      await run(seed, totals);
    } catch (error) {
      console.error(`failed with SEED=${seed}`);
      throw error;
    }
  }
  console.log(`${seeds.length} seeds × ${STEPS} steps: ${JSON.stringify(totals)}`);
});

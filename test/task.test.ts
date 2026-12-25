import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { RELEASE_ACTION, scriptedAgent } from '../server/agent.ts';
import { sha256, Tasks } from '../server/tasks.ts';
import { canonical } from '../src/protocol.ts';
import type { TaskEvent } from '../src/protocol.ts';
import { ATTEMPTS, decide } from '../src/task/decide.ts';
import { GapError, TaskStream } from '../src/task/stream.ts';
import { applyEvents, emptyView, readAction, readBlock, visible } from '../src/task/view.ts';
import type { View } from '../src/task/view.ts';

function setup() {
  const clock = { now: 1000 };
  const tasks = new Tasks(new DatabaseSync(':memory:'), () => clock.now);
  const taskId = tasks.create('release', 'Send it');
  const hash = sha256(canonical(RELEASE_ACTION));
  const ask = (action = RELEASE_ACTION) => tasks.requestApproval(taskId, action, 100);
  const executions = () => tasks.records().executions.length;
  return { clock, tasks, taskId, hash, ask, executions };
}

// ---- server ----

test('the log numbers events from 1 without holes, and is read from any point', () => {
  const { tasks, taskId } = setup();
  tasks.append(taskId, { type: 'text', text: 'a' }, { type: 'text', text: 'b' });
  assert.deepEqual(tasks.events(taskId).map((e) => e.seq), [1, 2, 3]);
  assert.deepEqual(tasks.events(taskId, 2).map((e) => e.seq), [3]);
  assert.deepEqual(tasks.events(taskId, 3), []);
});

test('an approval executes once, however often it is sent', () => {
  const { tasks, taskId, hash, ask, executions } = setup();
  const id = ask();
  assert.deepEqual(tasks.decide(taskId, id, hash, 'approved'), { status: 200, duplicate: false });
  assert.deepEqual(tasks.decide(taskId, id, hash, 'approved'), { status: 200, duplicate: true });
  assert.equal(executions(), 1);
  assert.equal(tasks.status(taskId)!.state, 'executed');
  assert.equal(tasks.events(taskId).filter((e) => e.type === 'executed').length, 1);
});

test('a retry of a successful approval succeeds even after it would have expired', () => {
  const { clock, tasks, taskId, hash, ask, executions } = setup();
  const id = ask();
  tasks.decide(taskId, id, hash, 'approved');
  clock.now += 10_000;
  assert.deepEqual(tasks.decide(taskId, id, hash, 'approved'), { status: 200, duplicate: true });
  assert.equal(executions(), 1);
});

test('the first decision wins', () => {
  const { tasks, taskId, hash, ask, executions } = setup();
  const id = ask();
  tasks.decide(taskId, id, hash, 'rejected');
  assert.deepEqual(tasks.decide(taskId, id, hash, 'approved'), { status: 409, reason: 'decided' });
  assert.equal(executions(), 0);
  assert.equal(tasks.status(taskId)!.state, 'rejected');
});

test('expiry: one millisecond before is accepted, on the deadline is refused', () => {
  const early = setup();
  const a = early.ask();
  early.clock.now += 99;
  assert.equal(early.tasks.decide(early.taskId, a, early.hash, 'approved').status, 200);

  const late = setup();
  const b = late.ask();
  late.clock.now += 100;
  assert.deepEqual(late.tasks.decide(late.taskId, b, late.hash, 'approved'), { status: 409, reason: 'expired' });
  assert.equal(late.executions(), 0);
  assert.equal(late.tasks.status(late.taskId)!.state, 'expired');
  assert.equal(late.tasks.events(late.taskId).filter((e) => e.type === 'expired').length, 1);
});

test('a changed action cannot be approved with the old id or the old hash', () => {
  const { tasks, taskId, hash, ask, executions } = setup();
  const first = ask();
  const second = ask({ ...RELEASE_ACTION, recipients: 24_000 });
  assert.deepEqual(tasks.decide(taskId, first, hash, 'approved'), { status: 409, reason: 'changed' });
  assert.deepEqual(tasks.decide(taskId, second, hash, 'approved'), { status: 409, reason: 'changed' });
  assert.deepEqual(tasks.decide(taskId, 'nope', hash, 'approved'), { status: 404, reason: 'unknown' });
  assert.equal(executions(), 0);
});

test('the scripted agent is deterministic and ends by proposing, not doing', async () => {
  const run = async () => {
    const steps = [];
    for await (const step of scriptedAgent(() => ({ tokenMs: 0, stepMs: 0 })).run('release')) steps.push(step);
    return steps;
  };
  const first = await run();
  assert.deepEqual(await run(), first);
  assert.deepEqual(first.at(-1), { type: 'action', action: RELEASE_ACTION });
});

// ---- app ----

const text = (seq: number, value = `${seq} `): TaskEvent => ({ seq, type: 'text', text: value });
const shownText = (view: View) => view.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('');

function manualStream(batchMs = 50) {
  let run: (() => void) | null = null;
  const views: View[] = [];
  const stream = new TaskStream((v) => views.push(v), {
    batchMs,
    schedule: (flush) => {
      run = flush;
      return () => (run = null);
    },
  });
  return { stream, views, tick: () => run?.() };
}

test('a batch is one screen update; without batching it is one per event', () => {
  const batched = manualStream();
  [1, 2, 3, 4].forEach((n) => batched.stream.receive(text(n)));
  assert.equal(batched.views.length, 0);
  batched.tick();
  assert.equal(batched.views.length, 1);
  assert.equal(shownText(batched.views[0]), '1 2 3 4 ');

  const single = manualStream(0);
  [1, 2, 3, 4].forEach((n) => single.stream.receive(text(n)));
  assert.equal(single.views.length, 4);
});

test('a resume point includes events not yet on screen; repeats are ignored and holes rejected', () => {
  const { stream, tick } = manualStream();
  stream.receive(text(1));
  stream.receive(text(2));
  assert.equal(stream.resumeAfter, 2);
  stream.receive(text(2));
  stream.receive(text(1));
  assert.throws(() => stream.receive(text(4)), GapError);
  stream.receive(text(3));
  tick();
  stream.receive(text(3));
  tick();
  assert.equal(shownText(stream.view), '1 2 3 ');
});

test('agent output becomes one of a fixed set of blocks', () => {
  assert.deepEqual(readBlock({ type: 'step', label: 'Read' }), { kind: 'step', label: 'Read' });
  assert.deepEqual(readBlock({ type: 'html', html: '<script>' }), { kind: 'unsupported', type: 'html' });
  assert.deepEqual(readBlock({ type: 'step', label: 5 }), { kind: 'unsupported', type: 'step' });
  assert.deepEqual(readBlock({ type: 'code', code: 'x'.repeat(2001) }), { kind: 'unsupported', type: 'code' });
  assert.deepEqual(readBlock(null), { kind: 'unsupported', type: 'unknown' });
});

test('text that hides or reorders characters is printed as codes', () => {
  assert.equal(visible('ok‮txt.exe​\nnext'), 'ok⟨U+202E⟩txt.exe⟨U+200B⟩\nnext');
  assert.deepEqual(readAction({ to: 'a‮b' }), [['to', 'a⟨U+202E⟩b']]);
});

test('an action that cannot be shown in full is not an action to approve', () => {
  assert.equal(readAction({ to: 'a', extra: { bcc: 'b' } }), null);
  assert.equal(readAction({}), null);
  assert.equal(readAction('send'), null);
  assert.equal(readAction({ body: 'x'.repeat(2001) }), null);
});

function pendingView(action: unknown = RELEASE_ACTION, hash = sha256(canonical(RELEASE_ACTION))) {
  return applyEvents(emptyView, [
    { seq: 1, type: 'approval_requested', approvalId: 'a', action: action as never, hash, expiresAt: 5000 },
  ]).approval!;
}

function fakeServer(...replies: ({ status: number; reason?: 'changed' } | 'lost')[]) {
  const bodies: unknown[] = [];
  return {
    bodies,
    deps: {
      sha256: async (s: string) => sha256(s),
      wait: async () => {},
      post: async (body: unknown) => {
        bodies.push(body);
        const reply = replies.shift() ?? 'lost';
        if (reply === 'lost') throw new Error('no response');
        return reply;
      },
    },
  };
}

test('the app sends nothing when the action on screen does not match its hash', async () => {
  const server = fakeServer();
  const tampered = pendingView({ ...RELEASE_ACTION, to: 'everyone@example.com' });
  assert.deepEqual(await decide(tampered, 'approved', server.deps), { ok: false, reason: 'changed' });
  const unshowable = pendingView({ nested: {} });
  assert.deepEqual(await decide(unshowable, 'approved', server.deps), { ok: false, reason: 'unreadable' });
  assert.equal(server.bodies.length, 0);
});

test('a lost response is retried with the same decision, a refusal is not', async () => {
  const lossy = fakeServer('lost', { status: 500 }, { status: 200 });
  assert.deepEqual(await decide(pendingView(), 'approved', lossy.deps), { ok: true });
  assert.equal(lossy.bodies.length, 3);
  assert.equal(new Set(lossy.bodies.map((b) => JSON.stringify(b))).size, 1);

  const refused = fakeServer({ status: 409, reason: 'changed' });
  assert.deepEqual(await decide(pendingView(), 'approved', refused.deps), { ok: false, reason: 'changed' });
  assert.equal(refused.bodies.length, 1);

  const gone = fakeServer();
  assert.deepEqual(await decide(pendingView(), 'approved', gone.deps), { ok: false, reason: 'unreachable' });
  assert.equal(gone.bodies.length, ATTEMPTS);
});

test('a replaced action is marked as changed', () => {
  const { tasks, taskId, ask } = setup();
  ask();
  assert.equal(applyEvents(emptyView, tasks.events(taskId)).approval!.changed, false);
  ask({ ...RELEASE_ACTION, subject: 'Other' });
  assert.equal(applyEvents(emptyView, tasks.events(taskId)).approval!.changed, true);
});

// The failure-and-recovery demo, on a real release build. Needs a booted emulator and an
// APK from `npm run build:apk`. Writes docs/evidence and docs/screenshots. It checks the
// server's database file, not only the screen.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { RELEASE_ACTION } from '../server/agent.ts';
import { sha256 } from '../server/tasks.ts';
import { canonical } from '../src/protocol.ts';
import type { TaskEvent } from '../src/protocol.ts';
import {
  adb, APP, byId, byText, launch, nodes, notificationIds, pid, screenshot, shell, statusIs, tap, tapCommand, waitFor,
} from './device.ts';

const PORT = 4108;
const URL = `http://127.0.0.1:${PORT}`;
const APK = process.env.APK ?? 'android/app/build/outputs/apk/release/app-release.apk';
const DB = '.verify/demo.db';
const LOG = 'docs/evidence/verify-emulator.log';
const GOOD_HASH = sha256(canonical(RELEASE_ACTION));
const ONGOING = 1;
const ALERT = 2;

for (const dir of ['.verify', 'docs/evidence', 'docs/screenshots']) mkdirSync(dir, { recursive: true });
writeFileSync(LOG, '');
const log = (line: string) => {
  console.log(line);
  appendFileSync(LOG, line + '\n');
};
const pass = (line: string) => log(`  PASS ${line}`);
const shot = (name: string) => screenshot(`docs/screenshots/${name}.png`);
const results: Record<string, unknown> = {};

// ---- the local server and its records ----

let server: ChildProcess | null = null;

async function startServer() {
  await assert.rejects(fetch(`${URL}/tasks/latest`), `port ${PORT} is already in use`);
  for (const suffix of ['', '-shm', '-wal']) rmSync(DB + suffix, { force: true });
  server = spawn(process.execPath, ['server/index.ts'], {
    env: { ...process.env, PORT: String(PORT), DB_PATH: DB },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.once('data', () => resolve());
    server!.once('exit', (code) => reject(new Error(`server exited with ${code}`)));
  });
}

async function control(path: string, body: object = {}) {
  const response = await fetch(`${URL}/control/${path}`, { method: 'POST', body: JSON.stringify(body) });
  return response.json() as Promise<any>;
}

function query(sql: string, ...values: string[]) {
  const db = new DatabaseSync(DB, { readOnly: true });
  db.exec('PRAGMA busy_timeout = 3000');
  const rows = db.prepare(sql).all(...values) as any[];
  db.close();
  return rows;
}

const taskId = () => query('SELECT id FROM tasks ORDER BY rowid DESC LIMIT 1')[0]?.id as string;
const events = (id = taskId()): TaskEvent[] =>
  query('SELECT seq, body FROM events WHERE task_id = ? ORDER BY seq', id).map((r) => ({ ...JSON.parse(r.body), seq: r.seq }));
const executions = () => query('SELECT * FROM executions ORDER BY rowid');
const attempts = (id = taskId()) => query('SELECT result FROM attempts WHERE task_id = ? ORDER BY rowid', id).map((r) => r.result);
const request = () => events().findLast((e) => e.type === 'approval_requested') as TaskEvent & { type: 'approval_requested' };
const waitingForApproval = () => waitFor('the server to ask for approval', () => request(), 90000);
const serverText = () => events().map((e) => (e.type === 'text' ? e.text : '')).join('');

async function post(approvalId: string, hash: string) {
  const response = await fetch(`${URL}/tasks/${taskId()}/approvals/${approvalId}`, {
    method: 'POST',
    body: JSON.stringify({ decision: 'approved', hash }),
  });
  return { http: response.status, ...((await response.json()) as object) };
}

// ---- the phone ----

/** The answer as the app renders it, read from the top and the bottom of the list. */
async function screenText(atTop = () => {}) {
  const read = () => nodes().filter((n) => n.id === 'answer').map((n) => n.text);
  const swipe = (from: number, to: number) => shell(`input swipe 360 ${from} 360 ${to} 100`);
  for (let i = 0; i < 3; i++) swipe(500, 1200);
  await sleep(800);
  const top = read();
  atTop();
  for (let i = 0; i < 3; i++) swipe(1000, 300);
  await sleep(800);
  return [...new Set([...top, ...read()])].join('');
}

/** Goes back to the two start buttons if a finished task is showing, then starts one. */
async function startTask(kind: 'summary' | 'release') {
  const at = await waitFor('the home or a finished task', () => byId(`start-${kind}`) ?? byId('new-task'));
  if (at.id === 'new-task') shell(tapCommand(at));
  const before = taskId();
  await tap(`start-${kind}`);
  return before;
}

async function begin(kind: 'summary' | 'release') {
  const before = await startTask(kind);
  await waitFor('the server to create the task', () => taskId() !== before);
}

async function run() {
  const prop = (name: string) => adb('shell', 'getprop', name).trim();
  const version = (name: string) => JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8')).version;
  results.environment = {
    date: new Date().toISOString(),
    device: `${prop('ro.product.model')} (emulator: ${prop('ro.kernel.qemu') === '1'})`,
    screen: adb('shell', 'wm', 'size').trim(),
    apiLevel: Number(prop('ro.build.version.sdk')),
    build: 'release APK, arm64-v8a',
    versions: Object.fromEntries(['expo', 'react-native', 'react', 'expo-crypto'].map((n) => [n, version(n)])),
    node: process.version,
  };
  log(JSON.stringify(results.environment));

  try {
    adb('uninstall', APP);
  } catch {
    // it was not installed
  }
  adb('install', APK);
  adb('reverse', `tcp:${PORT}`, `tcp:${PORT}`);
  await startServer();

  log('\n0. control: a short streamed task');
  await control('settings', { tokenMs: 40, stepMs: 1000 });
  launch();
  await waitFor('the home screen', () => byId('start-summary'));
  shot('1-home');
  await begin('summary');
  await statusIs('Done');
  assert.equal(await screenText(), serverText());
  assert.equal(executions().length, 0);
  assert.deepEqual(notificationIds(), []);
  shot('2-short-task');
  pass(`the screen text equals the server's ${events().length}-event log; nothing executed, no notification`);

  log('\na. the stream is cut in the middle of an answer');
  await control('settings', { tokenMs: 150 });
  await begin('summary');
  await waitFor('part of the answer', () => events().length >= 20);
  const cut = await control('cut', { forMs: 4000 });
  const seqAtCut = events().length;
  assert.equal(cut.cut, 1, 'there must have been one open stream to cut');
  await statusIs('Reconnecting…');
  shot('3-reconnecting');
  await statusIs('Done');
  const id = taskId();
  const afters = (await control('state')).streams.filter((s: any) => s.taskId === id).map((s: any) => s.after);
  const last = events().length;
  assert.equal(afters[0], 0);
  assert.ok(afters.length >= 2 && afters.at(-1) > 0 && afters.at(-1) < last, `resume points ${afters}`);
  assert.equal(await screenText(), serverText());
  results.cut = { eventsWhenCut: seqAtCut, resumedAfter: afters.at(-1), finalEvents: last, connections: afters };
  pass(`cut at event ~${seqAtCut} of ${last}, resumed after ${afters.at(-1)}; screen text equals the log, no gap or repeat`);

  log('\nb. approval needed while the app is in the background');
  await control('settings', { tokenMs: 40, stepMs: 5000, ttlMs: 120_000 });
  // First long task: Android asks for the notification permission before the task is created.
  const previous = await startTask('release');
  const allow = await waitFor('the permission dialog', () => nodes().find((n) => n.id.endsWith('permission_allow_button')));
  shell(tapCommand(allow));
  await waitFor('the server to create the task', () => taskId() !== previous);
  await waitFor('the foreground service', () => notificationIds().includes(ONGOING));
  const service = shell(`dumpsys activity services ${APP}`);
  assert.match(service, /isForeground=true/);
  const fgsType = service.match(/types=(?:0x)?([0-9a-fA-F]+)/)?.[1];
  assert.equal(Number.parseInt(fgsType ?? '0', 16), 1, 'foreground service type must be dataSync');
  shell('input keyevent KEYCODE_HOME');
  await waitFor('the app to leave the screen', () => !/topResumedActivity=.*agentcompanion/.test(shell('dumpsys activity activities')));
  assert.equal(request(), undefined, 'the app must be left before approval is asked');
  assert.ok(!notificationIds().includes(ALERT));
  await waitingForApproval();
  const asked = Date.now();
  await waitFor('the alert', () => notificationIds().includes(ALERT));
  results.alertDelayMs = Date.now() - asked;
  await waitFor('the service to stop', () => !notificationIds().includes(ONGOING));
  assert.equal(executions().length, 0, 'nothing runs before the approval');
  pass(`alert shown ${results.alertDelayMs} ms after the server's request was seen; the service then stopped`);
  shell('cmd statusbar expand-notifications');
  const alert = await waitFor('the alert in the shade', () => byText(/^Approval needed$/));
  await sleep(500);
  shot('4-notification');
  shell(tapCommand(alert));
  await statusIs('Needs your approval');
  await waitFor('the approve button', () => byId('approve'));
  shot('5-approval');
  await tap('approve');
  await statusIs('Executed once');
  assert.equal(executions().length, 1);
  assert.equal(executions()[0].hash, GOOD_HASH);
  assert.deepEqual(JSON.parse(executions()[0].action), RELEASE_ACTION);
  assert.deepEqual(attempts(), ['approved']);
  await waitFor('no notification left', () => notificationIds().length === 0);
  shot('6-executed');
  pass('opened from the notification and approved; the server holds exactly 1 execution with the hash of the shown action');

  log('\nc1. double tap on Approve');
  await control('settings', { stepMs: 500 });
  await begin('release');
  const approve = await waitFor('the approve button', () => byId('approve'));
  let before = executions().length;
  shell(`${tapCommand(approve)}; ${tapCommand(approve)}`);
  await statusIs('Executed once');
  await sleep(1500);
  assert.equal(executions().length, before + 1);
  results.doubleTap = attempts();
  assert.equal(attempts().filter((a) => a === 'approved').length, 1);
  pass(`1 execution; decision requests the server received: ${JSON.stringify(attempts())}`);

  log('\nc2. the server executes, the response is lost, the app retries');
  await begin('release');
  await waitFor('the approve button', () => byId('approve'));
  before = executions().length;
  await control('faults', { dropResponses: 1 });
  await tap('approve');
  await waitFor('the retry', () => attempts().length >= 2);
  await statusIs('Executed once');
  assert.deepEqual(attempts(), ['approved', 'duplicate']);
  assert.equal(executions().length, before + 1);
  const again = [await post(request().approvalId, GOOD_HASH), await post(request().approvalId, GOOD_HASH)];
  assert.ok(again.every((r: any) => r.http === 200 && r.duplicate));
  assert.equal(executions().length, before + 1);
  results.retry = attempts();
  pass(`1 execution after a lost response and 2 more replays: ${JSON.stringify(attempts())}`);

  log('\nd1. an approval expires');
  await control('settings', { ttlMs: 6000 });
  await begin('release');
  await waitingForApproval();
  await statusIs('Expired');
  before = executions().length;
  assert.ok(!byId('approve'), 'an expired approval has no approve button');
  shot('7-expired');
  const late = await post(request().approvalId, GOOD_HASH);
  assert.deepEqual({ http: late.http, reason: (late as any).reason }, { http: 409, reason: 'expired' });
  assert.equal(executions().length, before);
  pass('no button on screen, and the server refuses it: 409 expired');

  log('\nd2. the action changes while the phone still shows the old one');
  await control('settings', { ttlMs: 120_000 });
  await begin('release');
  await waitFor('the approve button', () => byId('approve'));
  const old = request();
  before = executions().length;
  await control('faults', { muted: true });
  await control('change-action', { to: 'all-customers@example.com', recipients: 24000 });
  assert.notEqual(request().hash, old.hash);
  assert.ok(byText(/^240$/), 'the phone still shows the old action');
  await tap('approve');
  await waitFor('the refusal', () => byId('refusal')?.text.startsWith('Refused: the action changed'));
  assert.deepEqual(attempts(), ['changed']);
  assert.equal(executions().length, before);
  shot('8-refused');
  assert.equal(byId('approve')?.enabled, false, 'the refused card cannot be approved again');
  pass('approval of the old action refused: 409 changed, nothing executed');
  await control('faults', { muted: false });
  await waitFor('the review button', () => byId('review'));
  await waitFor('the new action', () => byText(/^24000$/));
  assert.ok(!byId('approve'), 'the new action cannot be approved before it is opened');
  shot('9-changed');
  await tap('review');
  await waitFor('the approve button', () => byId('approve'));
  await tap('reject');
  await statusIs('Rejected');
  assert.equal(executions().length, before);
  assert.deepEqual(attempts(), ['changed', 'rejected']);
  pass('the new action needs a second look before Approve appears; rejected, nothing executed');

  log('\ne. the app process is killed');
  await control('settings', { stepMs: 5000 });
  await begin('release');
  await waitFor('work in progress', () => events().some((e) => e.type === 'block'));
  const pidBefore = pid();
  before = executions().length;
  shell(`am force-stop ${APP}`);
  assert.equal(pid(), '', 'the app process must be gone');
  assert.equal(request(), undefined, 'killed before the approval was asked');
  assert.deepEqual(notificationIds(), [], 'force stop also ends the watch');
  await waitingForApproval();
  launch();
  await statusIs('Needs your approval');
  await waitFor('the approve button', () => byId('approve'));
  assert.notEqual(pid(), pidBefore);
  shot('10-reopened');
  const hostile = () => {
    assert.ok(byText(/^https:\/\/example\.com\/notes$/), 'the link is printed');
    assert.ok(byText(/^Unsupported “html” content was not shown\.$/), 'the HTML block is not drawn');
    shot('11-agent-output');
  };
  assert.equal(await screenText(hostile), serverText());
  assert.equal(executions().length, before);
  pass('the agent link is printed as text and its HTML block is not drawn');
  pass(`process ${pidBefore} killed mid-task, reopened as ${pid()}: same text, approval waiting, nothing executed`);
  await tap('approve');
  await statusIs('Executed once');
  shell(`am force-stop ${APP}`);
  launch();
  await statusIs('Executed once');
  assert.ok(!byId('approve'));
  assert.equal(executions().length, before + 1);
  pass('killed again after approving: reopens as executed, no button, still 1 execution');

  log('\nf. renders for one streamed answer, batching on and off');
  await control('settings', { tokenMs: 15 });
  const renders: Record<'on' | 'off', number[]> = { on: [], off: [] };
  let logged = 0;
  for (let i = 0; i < 10; i++) {
    const mode = i % 2 === 0 ? 'on' : 'off';
    await begin('summary');
    await statusIs('Done');
    const stats = await waitFor('the stats line', () => byText(/· renders \d+ · batching/));
    const text = stats.text;
    const m = text.match(/^events (\d+) · renders (\d+) · batching (on|off)$/)!;
    assert.equal(m[3], mode);
    assert.equal(Number(m[1]), events().length);
    logged = events().length;
    renders[mode].push(Number(m[2]));
    log(`  run ${i + 1}: ${text}`);
    shell(tapCommand(stats));
    await waitFor('the switch', () => byText(mode === 'on' ? /batching off$/ : /batching on$/));
  }
  results.renders = { eventsPerAnswer: logged, tokenMs: 15, batchMs: 50, ...renders };
  pass(`renders per answer of ${logged} events: batching on ${renders.on}, off ${renders.off}`);

  results.totalExecutions = executions().length;
  log(`\nALL PASSED. ${executions().length} executions on the server, one per approval that was given.`);
}

try {
  await run();
} catch (error) {
  log(`\nFAILED: ${(error as Error).stack}`);
  try {
    shot('../../.verify/failure');
    log(nodes().filter((n) => n.text).map((n) => n.text).join(' | '));
  } catch {
    // the device is gone too
  }
  process.exitCode = 1;
} finally {
  writeFileSync('docs/evidence/verify-results.json', JSON.stringify(results, null, 2) + '\n');
  (server as ChildProcess | null)?.kill('SIGKILL');
  try {
    shell('cmd statusbar collapse');
    adb('reverse', '--remove', `tcp:${PORT}`);
    if (!process.env.KEEP_APP) adb('uninstall', APP);
  } catch {
    // nothing to clean
  }
}

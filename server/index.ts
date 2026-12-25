// Local stand-in for an agent backend. The app reads a task as a stream of JSON lines and
// posts decisions. "/control" lets the demo and the checks break things.
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Kind } from '../src/protocol.ts';
import { scriptedAgent, TITLES } from './agent.ts';
import { Tasks } from './tasks.ts';

const port = Number(process.env.PORT ?? 4108);
const dbPath = process.env.DB_PATH ?? 'server/data/tasks.db';
mkdirSync(dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL'); // the demo reads the records while the server writes
const tasks = new Tasks(db);

const settings = { tokenMs: 40, stepMs: 3000, ttlMs: 120_000 };
const faults = { muted: false, dropResponses: 0, downUntil: 0 };
const agent = scriptedAgent(() => settings);

type Reader = { taskId: string; sent: number; response: ServerResponse };
const readers = new Set<Reader>();
const streamLog: { taskId: string; after: number; at: number }[] = [];

function send(reader: Reader) {
  if (faults.muted) return;
  for (const event of tasks.events(reader.taskId, reader.sent)) {
    reader.response.write(JSON.stringify({ event }) + '\n');
    reader.sent = event.seq;
  }
}
tasks.onAppend = (taskId) => readers.forEach((r) => r.taskId === taskId && send(r));

// Heartbeat: a client that hears nothing for a while knows the connection is dead.
setInterval(() => {
  const latest = tasks.latest();
  if (latest) tasks.expire(latest.taskId);
  for (const reader of readers) {
    send(reader);
    reader.response.write('{"ping":1}\n');
  }
}, 1000);

function stream(taskId: string, after: number, response: ServerResponse) {
  streamLog.push({ taskId, after, at: Date.now() });
  response.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-cache' });
  response.write(JSON.stringify({ hello: { now: Date.now() } }) + '\n');
  const reader = { taskId, sent: after, response };
  readers.add(reader);
  response.on('close', () => readers.delete(reader));
  send(reader);
}

async function start(kind: Kind) {
  const taskId = tasks.create(kind, TITLES[kind]);
  // The agent runs on its own. It does not care whether anyone is listening.
  void (async () => {
    for await (const step of agent.run(kind)) {
      if (step.type === 'action') return tasks.requestApproval(taskId, step.action, settings.ttlMs);
      tasks.append(taskId, step);
    }
    tasks.append(taskId, { type: 'done' });
  })();
  return taskId;
}

async function readJson(request: IncomingMessage) {
  let body = '';
  for await (const chunk of request) body += chunk;
  return body ? JSON.parse(body) : {};
}

async function route(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url!, 'http://localhost');
  const reply = (status: number, body: unknown) => {
    // The verify script blocks for long stretches and would reuse a connection that has timed out.
    response.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
    response.end(JSON.stringify(body));
  };
  const [root, id, leaf, approvalId] = url.pathname.slice(1).split('/');

  if (root === 'control') {
    const body = await readJson(request);
    if (id === 'settings') return reply(200, Object.assign(settings, body));
    if (id === 'faults') return reply(200, Object.assign(faults, body));
    if (id === 'cut') {
      faults.downUntil = Date.now() + (body.forMs ?? 0);
      const open = readers.size;
      readers.forEach((r) => r.response.destroy());
      readers.clear();
      return reply(200, { cut: open });
    }
    if (id === 'change-action') {
      const latest = tasks.latest()!;
      const pending = tasks.pending(latest.taskId);
      if (!pending) return reply(409, { error: 'nothing is waiting for approval' });
      tasks.requestApproval(latest.taskId, { ...pending.action, ...body }, settings.ttlMs);
      return reply(200, { replaced: pending.approvalId });
    }
    if (id === 'state') return reply(200, { ...tasks.records(), streams: streamLog });
    return reply(404, {});
  }

  if (root !== 'tasks') return reply(404, {});
  if (request.method === 'POST' && !id) {
    const { kind } = await readJson(request);
    if (!(kind in TITLES)) return reply(400, { error: 'unknown kind' });
    return reply(200, { taskId: await start(kind as Kind) });
  }
  if (id === 'latest') return reply(200, tasks.latest());
  if (leaf === 'events') {
    if (Date.now() < faults.downUntil) return response.destroy();
    return stream(id, Number(url.searchParams.get('after') ?? 0), response);
  }
  if (leaf === 'status') {
    const status = tasks.status(id);
    return status ? reply(200, status) : reply(404, {});
  }
  if (request.method === 'POST' && leaf === 'approvals') {
    const { decision, hash } = await readJson(request);
    if (decision !== 'approved' && decision !== 'rejected') return reply(400, { error: 'bad decision' });
    const outcome = tasks.decide(id, approvalId, String(hash), decision);
    if (faults.dropResponses > 0) {
      faults.dropResponses -= 1;
      return response.destroy(); // the server acted, the app never hears it
    }
    return reply(outcome.status, outcome);
  }
  reply(404, {});
}

const http = createServer((request, response) => {
  route(request, response).catch((error) => {
    console.error(error);
    response.destroy();
  });
});

// Loopback by default: the emulator or phone reaches it through `adb reverse`.
// HOST=0.0.0.0 opens it, control API and approvals included, to everyone on your network.
const host = process.env.HOST ?? '127.0.0.1';
http.listen(port, host, () => console.log(`agent server on ${host}:${port}, database ${dbPath}`));

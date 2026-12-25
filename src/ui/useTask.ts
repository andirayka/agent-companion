import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { fetch } from 'expo/fetch';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import TaskWatch from '../../modules/task-watch/index.ts';
import type { Decision, Kind } from '../protocol.ts';
import { followTask } from '../task/connect.ts';
import { decide } from '../task/decide.ts';
import type { DecisionResult } from '../task/decide.ts';
import { TaskStream } from '../task/stream.ts';
import { emptyView } from '../task/view.ts';
import type { Approval } from '../task/view.ts';

const SERVER = process.env.EXPO_PUBLIC_SERVER_URL ?? 'http://127.0.0.1:4108';
const BATCH_MS = 50;

type Task = { taskId: string; kind: Kind };
export type Refused = { approvalId: string; reason: Extract<DecisionResult, { ok: false }>['reason'] };

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A request that gives up, so that a lost response becomes a retry. */
async function request(path: string, body?: object) {
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 5000);
  try {
    const response = await fetch(`${SERVER}${path}`, {
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
      signal: abort.signal,
    });
    return { status: response.status, data: await response.json() };
  } finally {
    clearTimeout(timeout);
  }
}

async function mayNotify() {
  if (Platform.OS !== 'android' || Platform.Version < 33) return true;
  const answer = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  return answer === PermissionsAndroid.RESULTS.GRANTED;
}

export function useTask() {
  /** `undefined` while the server has not answered yet, `null` when there is no task. */
  const [task, setTask] = useState<Task | null | undefined>(undefined);
  const [view, setView] = useState(emptyView);
  const [online, setOnline] = useState(true);
  const [batching, setBatching] = useState(true);
  const [notificationsOff, setNotificationsOff] = useState(false);
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState<Refused | null>(null);
  const clockOffset = useRef(0);
  const stream = useRef<TaskStream | null>(null);
  const busy = useRef(false);
  /** The approval the server has already accepted a decision for. */
  const settled = useRef('');
  const batchingNow = useRef(batching);
  batchingNow.current = batching;
  if (stream.current) stream.current.batchMs = batching ? BATCH_MS : 0;

  const show = useCallback((next: Task | null) => {
    setView(emptyView);
    setRefused(null);
    setSending(false);
    setTask(next);
  }, []);

  // The server knows the task, so nothing about it has to survive on the phone.
  useEffect(() => {
    let stopped = false;
    void (async () => {
      while (!stopped) {
        try {
          const latest = await request('/tasks/latest');
          if (!stopped) show(latest.data);
          return;
        } catch {
          setOnline(false);
          await wait(1500);
        }
      }
    })();
    return () => {
      stopped = true;
    };
  }, [show]);

  useEffect(() => {
    if (!task) return;
    const events = new TaskStream(setView, { batchMs: batchingNow.current ? BATCH_MS : 0 });
    stream.current = events;
    const stop = followTask(`${SERVER}/tasks/${task.taskId}/events`, events, {
      onOnline: setOnline,
      onServerTime: (now) => (clockOffset.current = now - Date.now()),
    });
    return () => {
      stop();
      events.close();
    };
  }, [task]);

  // Watch a long task while it can still need us. Android only lets this start while the
  // app is on screen, so it starts now and not when the app is left.
  const watching = task?.kind === 'release' && view.lastSeq > 0 && !view.done;
  useEffect(() => {
    if (!watching) return;
    const start = () => TaskWatch.start(`${SERVER}/tasks/${task!.taskId}/status`);
    start();
    // An alert that was tapped is gone; watch again in case the app is left undecided.
    const subscription = AppState.addEventListener('change', (state) => state === 'active' && start());
    return () => subscription.remove();
  }, [watching, task]);

  const outcome = view.approval?.outcome;
  useEffect(() => {
    if (outcome && outcome !== 'pending') TaskWatch.clearAlert();
  }, [outcome]);

  // Stable, so that the memoised answer is only rendered when the answer changes.
  const toggleBatching = useCallback(() => setBatching((on) => !on), []);

  async function startTask(kind: Kind) {
    if (busy.current) return;
    busy.current = true;
    try {
      if (kind === 'release') setNotificationsOff(!(await mayNotify()));
      const created = await request('/tasks', { kind });
      show({ taskId: created.data.taskId, kind });
    } catch {
      setOnline(false);
    } finally {
      busy.current = false;
    }
  }

  async function respond(approval: Approval, decision: Decision) {
    // The second tap of a double tap, whether the first is still on its way or already answered.
    if (busy.current || settled.current === approval.id) return;
    busy.current = true;
    setSending(true);
    setRefused(null);
    const result = await decide(approval, decision, {
      sha256: (text) => digestStringAsync(CryptoDigestAlgorithm.SHA256, text),
      post: async (body) => {
        const { status, data } = await request(`/tasks/${task!.taskId}/approvals/${approval.id}`, body);
        return { status, reason: data.reason };
      },
      wait,
    });
    busy.current = false;
    // After a success the buttons stay off until the stream shows the outcome.
    if (result.ok) settled.current = approval.id;
    else {
      setSending(false);
      setRefused({ approvalId: approval.id, reason: result.reason });
    }
  }

  return {
    task,
    view,
    online,
    batching,
    notificationsOff,
    sending,
    refused,
    clockOffset,
    startTask,
    respond,
    newTask: () => show(null),
    toggleBatching,
  };
}

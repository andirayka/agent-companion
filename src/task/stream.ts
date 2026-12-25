// Takes events as they arrive and hands the screen a new view at most every `batchMs`.
import type { TaskEvent } from '../protocol.ts';
import { applyEvents, emptyView } from './view.ts';
import type { View } from './view.ts';

export class GapError extends Error {}

type Options = {
  /** 0 updates the screen for every event, to compare. */
  batchMs?: number;
  schedule?: (run: () => void, ms: number) => () => void;
};

const timer = (run: () => void, ms: number) => {
  const id = setTimeout(run, ms);
  return () => clearTimeout(id);
};

export class TaskStream {
  view: View = emptyView;
  batchMs: number;
  private waiting: TaskEvent[] = [];
  private cancel: (() => void) | null = null;
  private onView: (view: View) => void;
  private schedule: NonNullable<Options['schedule']>;

  constructor(onView: (view: View) => void, { batchMs = 50, schedule = timer }: Options = {}) {
    this.onView = onView;
    this.batchMs = batchMs;
    this.schedule = schedule;
  }

  /** Everything up to here is on screen or waiting to be. A reconnect asks for what follows. */
  get resumeAfter() {
    return this.waiting.at(-1)?.seq ?? this.view.lastSeq;
  }

  receive(event: TaskEvent) {
    if (event.seq <= this.resumeAfter) return; // already have it
    if (event.seq !== this.resumeAfter + 1) {
      throw new GapError(`got seq ${event.seq} after ${this.resumeAfter}`);
    }
    this.waiting.push(event);
    if (this.batchMs === 0) this.flush();
    // Started by the first event and not restarted by later ones, so a constant stream still draws.
    else this.cancel ??= this.schedule(() => this.flush(), this.batchMs);
  }

  flush() {
    this.cancel?.();
    this.cancel = null;
    if (this.waiting.length === 0) return;
    this.view = applyEvents(this.view, this.waiting.splice(0));
    this.onView(this.view);
  }

  close() {
    this.cancel?.();
    this.cancel = null;
    this.onView = () => {};
  }
}

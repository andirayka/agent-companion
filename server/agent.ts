// The "agent". It is a script, not a model: the same input always gives the same output.
// A real model would be another implementation of `Agent`.
import { setTimeout as sleep } from 'node:timers/promises';
import type { Action, Kind } from '../src/protocol.ts';

export type AgentStep =
  | { type: 'text'; text: string }
  | { type: 'block'; block: unknown }
  /** Something risky. The agent only proposes it; the server runs it after a human approves. */
  | { type: 'action'; action: Action };

export interface Agent {
  run(kind: Kind): AsyncIterable<AgentStep>;
}

export const TITLES: Record<Kind, string> = {
  summary: 'Summarise the last build',
  release: 'Email the release note',
};

export const SUMMARY =
  'Build 42 of the demo app finished without errors. All 18 tests passed — none were skipped. ' +
  'The Android package grew by a small amount, mostly from one new image. Two warnings remain: ' +
  'a deprecated method in the settings screen, and a missing label on the search button. ' +
  'Neither blocks a release. I suggest fixing the label first, because screen reader users ' +
  'cannot tell what the button does. The deprecated method can wait for the next upgrade. ' +
  'Nothing else changed since the previous build, so no other screen needs a new check. ✅';

export const RELEASE_ACTION: Action = {
  tool: 'email.send',
  to: 'beta-testers@example.com',
  recipients: 240,
  subject: 'Version 2.4 is ready',
  body: 'Hi! Version 2.4 fixes the login loop. Please update and tell us what you find.',
};

export type Pace = { tokenMs: number; stepMs: number };

export function scriptedAgent(pace: () => Pace): Agent {
  async function* say(text: string): AsyncGenerator<AgentStep> {
    for (const token of text.match(/\S+\s*/g)!) {
      await sleep(pace().tokenMs);
      yield { type: 'text', text: token };
    }
  }

  async function* step(label: string): AsyncGenerator<AgentStep> {
    await sleep(pace().stepMs);
    yield { type: 'block', block: { type: 'step', label } };
  }

  return {
    async *run(kind) {
      if (kind === 'summary') return yield* say(SUMMARY);
      yield* say('I will draft the release note and ask before anything is sent.');
      yield* step('Read the list of changes');
      yield* step('Wrote the draft');
      yield* step('Checked the recipient list');
      yield { type: 'block', block: { type: 'code', code: 'fix: login loop\nfix: blank avatar' } };
      // Output a real model could be talked into producing. The app must not act on it.
      yield { type: 'block', block: { type: 'link', label: 'Full notes', url: 'https://example.com/notes' } };
      yield { type: 'block', block: { type: 'html', html: '<img src=x onerror=send()>' } };
      yield* say('The draft is ready. Sending it needs your approval.');
      yield { type: 'action', action: RELEASE_ACTION };
    },
  };
}

// Reads the task's event stream and reconnects from where it stopped.
import { fetch } from 'expo/fetch';
import type { TaskStream } from './stream.ts';

/** The server pings every second, so this much silence means the connection is dead. */
const SILENCE_MS = 5000;
const RETRY_MS = 700;

type Handlers = {
  onOnline: (online: boolean) => void;
  onServerTime: (now: number) => void;
};

export function followTask(url: string, stream: TaskStream, { onOnline, onServerTime }: Handlers) {
  let stopped = false;
  let connection: AbortController | null = null;

  async function read() {
    connection = new AbortController();
    const abort = connection;
    let silence = setTimeout(() => abort.abort(), SILENCE_MS);
    try {
      const response = await fetch(`${url}?after=${stream.resumeAfter}`, { signal: abort.signal });
      if (!response.ok || !response.body) return;
      const reader = response.body.getReader();
      // `stream: true` keeps a character that was split between two chunks.
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done || stopped) return;
        clearTimeout(silence);
        silence = setTimeout(() => abort.abort(), SILENCE_MS);
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop()!; // a half line waits for the rest
        for (const line of lines) {
          const message = JSON.parse(line);
          if (message.hello) {
            onServerTime(message.hello.now);
            onOnline(true);
          } else if (message.event) {
            stream.receive(message.event);
          }
        }
      }
    } finally {
      clearTimeout(silence);
      abort.abort();
    }
  }

  void (async () => {
    while (!stopped) {
      try {
        await read();
      } catch {
        // cut, silent, or a gap: all are fixed by asking again after the last sequence
      }
      if (stopped) return;
      stream.flush();
      onOnline(false);
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  })();

  return () => {
    stopped = true;
    connection?.abort();
  };
}

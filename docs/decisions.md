# Decisions

## 1. The server owns the task as a numbered log; the phone stores nothing

Every change to a task is one event with the next `seq` ([`server/tasks.ts`](../server/tasks.ts)).
The app reads `GET /tasks/:id/events?after=N` as a stream of JSON lines. After a cut it
asks again after the last `seq` it received; after the process is killed it starts at 0.
The agent keeps running either way. A repeat is ignored and a hole forces a reconnect
([`src/task/stream.ts`](../src/task/stream.ts)).

It is HTTP rather than a WebSocket because events only flow one way, and a decision is a
normal request with a status code.

**Rejected:** saving the answer on the phone and merging after a restart. It adds a second
copy of the truth, and is only needed to read a task offline.

## 2. An approval names one request and the hash of what was on screen

The app hashes the action it is showing, not the hash the server sent
([`src/task/decide.ts`](../src/task/decide.ts)). The server runs it only if that request is
still the newest, the hash matches and the time has not passed, and records the execution
in the same transaction as the decision, with the approval id as primary key. So a double
tap, a retry after a lost response or a replay all return the first answer.

A change makes a new request with a new id, and the app asks for one more tap before it
shows Approve for it.

**Rejected:** "approve the task's pending action", which approves whatever is there when the
request arrives. Also rejected: relying on a disabled button, which does nothing about
retries.

## 3. A foreground service that polls, only for a task the user started

There is no Firebase project, so there is no push. While a long task can still need the
user, a `dataSync` foreground service in [`modules/task-watch`](../modules/task-watch) asks
the server for the status every 2 s, shows an ongoing notification, raises an alert when
approval is needed and then stops. It is started while the app is on screen, because
Android 12+ [restricts starting one from the background](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start).

`dataSync` covers fetching data over the network. On Android 15+ it is limited to
[6 hours a day](https://developer.android.com/develop/background-work/services/fgs/timeout),
and `onTimeout` stops the service.

**Rejected:**
- `shortService`: about 3 minutes, shorter than a long task.
- `specialUse`: needs a justification reviewed by Google Play, for cases no other type covers.
- `remoteMessaging`: meant for carrying text messages between a user's devices.
- A [user-initiated data transfer job](https://developer.android.com/develop/background-work/background-tasks/uidt):
  Android 14+ only, and waiting for a status is not a transfer. It is the one I would look
  at again if `dataSync` were restricted further.
- WorkManager: it decides when to run, so the alert could come long after the question.
- Keeping the JavaScript stream open in the background: nothing keeps the process alive.

## 4. Streamed text is applied in 50 ms batches

The server sends a token at a time. The app collects events for 50 ms and renders once.
The first event starts the timer and later ones do not restart it, so a steady stream still
draws. The sequence number counts waiting events, so a cut never loses a batch.

**Rejected:** a render per event, which the app can still do (tap the stats line) so the two
can be compared. Also rejected: a debounce, which never fires while tokens keep coming.

## 5. Agent output is data, in a fixed set of blocks

Text, step, code and link are the only things the app draws
([`src/task/view.ts`](../src/task/view.ts)). A link is printed, not tappable. Anything else
shows "unsupported content". Invisible and text-reordering characters are printed as
their codes, so an action cannot read differently from what it is.

**Rejected:** rendering Markdown or HTML from the model. It is nicer, and it lets text that
a model was tricked into writing load an image, or disguise a link.

# agent-companion

The phone side of an AI agent product has three hard moments: the answer is streaming and the
connection drops, a long task needs a decision after you have left the app, and a tap on
"Approve" must not run the wrong thing or run it twice. This is a small React Native
(Android) app that handles each one and checks it against the server's records.

> **There is no AI model here.** The "agent" is a script with fixed output, on a local Node
> server. It sends no email; "executing" an action writes one database row. A real model
> would implement the one-method `Agent` interface in [`server/agent.ts`](server/agent.ts).
> What this shows is mobile engineering, not AI quality.

| Approval asked in the background | Exactly what will run | The action changed |
| --- | --- | --- |
| <img src="docs/screenshots/4-notification.png" width="240" alt="Notification: approval needed"> | <img src="docs/screenshots/5-approval.png" width="240" alt="The approval card with every field of the email"> | <img src="docs/screenshots/8-refused.png" width="240" alt="Approval refused because the action changed"> |

## How it works

```
 phone                                                  local Node server (stand-in)

 screen ◀── view ◀── TaskStream ◀── GET /tasks/:id/events?after=N ── event log, seq 1,2,3…
                     (50 ms batch)                                       ▲
 Approve ── hash of the shown action ── POST …/approvals/:id ──▶ checks, then 1 execution row
                                                                         ▲
 TaskWatchService ── GET /tasks/:id/status, every 2 s ──▶          Agent (scripted)
 (Kotlin, foreground service)
```

- **Stream:** JSON lines over HTTP. The app resumes after the last `seq` it has.
- **Approval:** bound to one request id and the SHA-256 of the action on screen. It expires,
  runs at most once, and is refused if the action was replaced.
- **Background:** a foreground service watches a task you started and notifies you. It is
  **not a push**.
- **Agent output:** four typed blocks, drawn as plain text. Nothing opens or runs by itself.

<img src="docs/screenshots/11-agent-output.png" width="240" alt="Agent output: steps, code, a link printed as text, and a blocked HTML block">

Reasons and rejected options: [`docs/decisions.md`](docs/decisions.md).

## Run it

Needs Node 24 or newer, the Android SDK and JDK 17. Android only.

```sh
npm ci
npm run build:apk
adb install android/app/build/outputs/apk/release/app-release.apk
npm run server                        # terminal 1, port 4108
adb reverse tcp:4108 tcp:4108
adb shell am start -n com.andirayka.agentcompanion/.MainActivity

# slow the agent down, then break things
curl -d '{"stepMs":8000,"ttlMs":300000}' localhost:4108/control/settings
curl -d '{"forMs":5000}' localhost:4108/control/cut                  # drop the stream
curl -d '{"recipients":24000}' localhost:4108/control/change-action  # while approval waits
curl -d '{"dropResponses":1}' localhost:4108/control/faults          # lose the next answer
curl -d '{}' localhost:4108/control/state                            # executions and attempts
```

## Verify it

```sh
npm run check              # typecheck and tests, no device needed
npm run build:apk
npm run verify:emulator    # needs one booted emulator; DEVICE=<serial> to choose
```

`verify:emulator` installs the release APK, starts and stops its own server on port 4108, and
**uninstalls the app before and after** (`KEEP_APP=1` keeps it). It reads the screen with
`uiautomator` and compares it with the server's database:

| Step | Failure | Checked |
| --- | --- | --- |
| 0 | none (control) | screen text equals the server's log; nothing executed |
| a | stream cut mid-answer | resumes after the last `seq`; no gap or repeat |
| b | app left during a long task | notification, opened from the shade, approved, 1 execution with the shown action's hash |
| c | double tap; response lost; replays | 1 execution each time |
| d | approval expires; action changes under a stale screen | no button and 409 `expired`; 409 `changed`; nothing executed |
| e | app force-stopped mid-task, and again after approving | correct state and text on reopen |
| f | 10 streamed answers | renders with batching on and off |

It also checks that the agent's link is printed as text and its HTML block is not drawn.

## Measured results

All device numbers are **emulator results**; they say nothing certain about a phone.
Android emulator `sdk_gphone64_arm64`, API 36, 720×1600, release APK (arm64-v8a), Expo 58.1.5,
React Native 0.88.2, React 19.3.0, expo-crypto 58.0.9, Node 25.9.0, on a Mac that was running
other builds and emulators at the same time. Raw output:
[log](docs/evidence/verify-emulator.log), [JSON](docs/evidence/verify-results.json).

| What | Result |
| --- | --- |
| Stream cut at event 21 of 95 | reconnected with `after=21`; screen text equals the server's log |
| Alert after the server asked for approval | 529 ms in this run; with a 2 s poll, expect up to about 2 s |
| Double tap | 1 request, 1 execution |
| Response lost, then 2 more replays | 4 requests (`approved`, then `duplicate` ×3), 1 execution |
| Expired approval | no button; server answers 409 `expired` |
| Action changed under a stale screen | 409 `changed`, nothing executed |
| Executions for the whole demo | 4, one per approval given |

One earlier run received two requests for a double tap, and executed once
([excerpt](docs/evidence/double-tap.txt)). The server is what guarantees "once", not the button.

### Renders for one streamed answer

95 events, one token every 15 ms, five runs per mode, alternating.

| | Batching on (50 ms) | Batching off |
| --- | --- | --- |
| Renders of the answer, per run | 23, 23, 23, 23, 22 | 94, 93, 94, 94, 94 |

Only render counts were measured, not frame times, CPU or battery, and the answer is short.

### Random test

[`test/random.test.ts`](test/random.test.ts) joins the real client stream and decision code to the
real server logic through a fake network: 200 seeds of 200 steps. In one run it made 609 tasks,
cut 2,320 connections, skipped events 916 times, restarted the app 1,138 times, lost 288 requests
and 372 responses, executed 265 actions, and refused 881 decisions as changed, 138 as already
decided and 49 as expired ([output](docs/evidence/check.log)). After every step the text has no
gap or repeat; whatever executed was the newest request, in time, and the one on the user's
screen; and no task executed twice.

I broke four things one at a time: the resume point, the newest-request check, the expiry check
and the duplicate check. The random test failed each time
([diffs and output](docs/evidence/break-check.txt)).

## Replacing it with push

With Firebase, the service and the polling go away:

1. The app gets an FCM token and registers it with the server.
2. When the server appends `approval_requested`, it sends a high-priority message with the
   task id only. The action stays on the server.
3. Android delivers it even with the app's process gone, and the tap opens the app, which
   reads the log as it does today.

The approval rules do not change. Push has its own limits (delivery is not guaranteed, and a
force-stopped app gets none), so the server's log would stay the source of truth.

## Not yet verified: on a real phone

Nothing here has run on a physical phone.

```sh
# 1. The scripted demo over USB. It was written for a 720×1600 emulator; its swipes and
#    its taps in the notification shade may need changes on a phone. It uninstalls the app.
npm run build:apk
DEVICE=<phone serial> npm run verify:emulator

# 2. By hand, for what the emulator cannot show
adb -s <serial> install android/app/build/outputs/apk/release/app-release.apk
adb -s <serial> reverse tcp:4108 tcp:4108
npm run server
curl -d '{"stepMs":300000,"ttlMs":900000}' localhost:4108/control/settings   # asks after 15 min
```

For step 2, tap "Email the release note" and then, one run each:

- turn the screen off, unplug USB and leave the phone still: does the alert arrive, and how
  late? Unplugging ends `adb reverse`, so use Wi-Fi for this one: `HOST=0.0.0.0 npm run server`
  and build with `EXPO_PUBLIC_SERVER_URL=http://<computer ip>:4108`. That opens the server,
  approvals included, to your network.
- swipe the app away from recents: is the ongoing notification still there?
- use the phone normally for 20 minutes on the default battery settings.
- deny the notification permission on a fresh install: the app should say you will not be told.

## Known limits

- **No push.** The watch is a service that polls. It ends if the app is force-stopped or the
  process dies, and nothing restarts it; the task goes on, and the app shows it when reopened.
- **Doze was not tested.** With the screen off and the phone still, Android
  [suspends network access](https://developer.android.com/training/monitoring-device-state/doze-standby),
  so the alert can be late. Swiping from recents and vendor battery limits are untested too.
- Android allows a `dataSync` service 6 hours a day on Android 15+. The timeout handler was
  not exercised.
- The watch is only started for a task started or opened on this phone.
- Polling every 2 s costs battery. Battery use was not measured.
- No accounts, no authentication, no TLS: anyone who can reach the server can approve. The
  hash binds the content, not the person. Cleartext traffic is enabled for the local server.
- "At most once" covers this server's database. A real external action would also need an
  idempotency key at the other service.
- A server restart keeps the log and a waiting approval (not tested), but the agent does not continue a
  task it was in the middle of.
- One user, and the app shows only the latest task.
- An action too long for one screen has to be scrolled. Approve does not wait for that.
- The phone keeps no copy of a task, so nothing can be read offline.
- The random test's network repeats, skips, cuts and loses; it is not a model of TCP.
- Android only. Nothing is claimed about iOS.

## License

[MIT](LICENSE)

# Interview notes

**1. Is there a real model behind this?**
No. [`server/agent.ts`](../server/agent.ts) is a script behind a one-method `Agent`
interface. A model would be another implementation that yields text, blocks and proposed
actions. The mobile problems here (resuming, approval, background) do not depend on it.
Token timing, errors and cost of a real model are not covered.

**2. What happens if the connection drops in the middle of an answer?**
The app reconnects and asks for events after the last `seq` it received, including ones not
yet rendered ([`src/task/stream.ts`](../src/task/stream.ts),
[`src/task/connect.ts`](../src/task/connect.ts)). The server pings every second, so 5 s of
silence also counts as a drop.

**3. How do you know an action runs at most once?**
The server decides in one transaction, keyed by approval id
([`server/tasks.ts`](../server/tasks.ts)). Here the "action" is a database row. A real email
API is outside that transaction: I would pass it the approval id as an idempotency key, and
reconcile when the answer is unknown.

**4. Why hash the action if the server already has it?**
The hash says which content the user saw. If the server's action differs from the screen,
for any reason, the request does not match. It is not a signature: it does not prove who
approved. That needs authentication and, for risky actions, a device-bound key.

**5. Why is this not a push notification?**
A push needs a server-to-device channel, here FCM, and there is no Firebase project. This is
a service on the phone asking the server. See
[Replacing it with push](../README.md#replacing-it-with-push).

**6. What can stop the notification from arriving?**
Force stop or a process kill (nothing restarts the watch), notification permission denied,
Doze once the screen has been off and the phone still, and vendor battery limits. Only the
first was tested ([README](../README.md#known-limits)).

**7. How do you know the random test is not passing by luck?**
I broke four things one at a time and it failed each time
([`docs/evidence/break-check.txt`](evidence/break-check.txt)). The first version did not: its
check ran inside the fake `post`, where the retry code swallowed the failure.

**8. What would you change for production?**
Authentication and TLS; a real model behind the interface, with cancel and errors as events;
FCM instead of polling; an agent that survives a server restart; approval behind biometrics
for high-risk actions; and paging or snapshots when a log gets long.

# Architecture

Skywing splits desktop control into three replaceable layers, and treats voice as a second
way in rather than a fourth layer. Nothing below is a build artifact: the host loads
`lib/index.js`, the browser loads `client.js`, and both run as written.

```
 conversation / voice
        │
        ▼
 ┌──────────────┐  desktop_task · desktop_observe · desktop_act
 │ DSH planner  │──────────────────────────────┐
 └──────────────┘                              ▼
                                   ┌──────────────────────┐
                                   │ Orchestrator         │  mutex · session lock · safety preflight
                                   └──────────┬───────────┘
                    screenshot + UIA controls │ ▲ batch of 1–5 actions
                                              ▼ │
                                   ┌──────────────────────┐
                                   │ Vision sub-brain     │  any DSH provider with image input
                                   └──────────────────────┘
                                              │ validated actions
                                              ▼
                                   ┌──────────────────────┐
                                   │ Actuator             │  DeskDive · native secondary display
                                   └──────────────────────┘
```

## Layers

| Layer | File | Owns | Never does |
| --- | --- | --- | --- |
| Planner | DSH host model | The goal, the plan, when to call a tool | See pixels or send input |
| Orchestrator | `lib/orchestrator.js` | The observe → decide → act loop, limits, interruption | Decide what to click |
| Sub-brain | `lib/subbrain-dsh.js` | One decision per frame: status plus a small action batch | Execute anything |
| Actuator | `lib/actuator-deskdive.js`, `lib/actuator-dual-monitor.js` | Capture, input, pause and stop | Interpret the goal |
| UIA provider | `lib/uia-windows.js` | Numbered controls for the captured window | Input |
| Voice | `lib/voice-dashscope.js`, `lib/voice-gemini-live.js` | Audio transport, transcripts, tool calls | Guess coordinates |
| Vision stream | `lib/vision-stream.js` | Pacing live frames from the actuator to the voice socket | Input, or deciding anything |
| Recorder | `lib/recorder.js` | Redacted JSONL + Markdown activity logs, listing, search | Input, or gating any other layer |

The shapes that cross these boundaries are listed in `lib/contracts.js`.

## One step of a task

1. **Observe.** The actuator returns a JPEG (at most 1280×720 by default), the monitor bounds
   in physical pixels, the window it considers on top, and an *envelope*: session, generation,
   sequence number, scene revision and observation ID. The UIA provider adds up to 80 enabled,
   on-screen controls, each with a `som_id` that is valid for this frame only.
2. **Decide.** The sub-brain sees the goal, the last two frames, the actions already taken and
   the control list. It answers with one JSON object: `continue` with 1–5 actions, or `done`,
   `blocked` or `needs_confirmation` with none. Malformed or truncated JSON is rejected, never
   repaired.
3. **Preflight.** Every reference in the batch is resolved and every action is risk-checked
   before the first input. A bad or risky tail never lets a prefix run.
4. **Act.** Each action carries the envelope. The actuator refuses it if the session,
   generation, sequence or observation no longer match, so a stale plan cannot land on a
   changed screen. After a spatial action clears the observation, the loop re-observes
   before the next spatial action.

The loop ends on `done`, on a step or time limit (15 steps and 120 s by default), on a
confirmation request, or on any interruption. Results carry metadata only; screenshots are
never returned to the planner except through `desktop_observe`.

## Actuators

**DeskDive** (`deskdive.exe mcp`) is a separate program. Skywing speaks JSON-RPC to it over
stdio, strips proxy variables from its environment, and restarts it after a stop, because a
stopped DeskDive session is terminal.

**Native secondary display** is one warm Windows PowerShell worker that compiles
`lib/dual-monitor.cs`. It captures with a single GDI blit and delivers each action by the
least intrusive route that the target accepts:

1. UI Automation patterns (invoke, toggle, select, set value),
2. posted window messages, skipped for hosts known to ignore them,
3. *borrow*: move the real pointer or focus, act, and put them back according to the control
   mode.

On a multi-display desktop the primary display is read-only. The physical pointer entering
the secondary display pauses work and hides the virtual cursor.

**Control modes.** `actuator.fallbackMode` is one of `flash-borrow` (default: return the
pointer and restore the foreground window), `keep-focus` (return the pointer, keep the target
in the foreground), `takeover` (leave the pointer parked, keep focus) and `focusless-only`
(stages 1 and 2 only; drags, chords, holds and atomic text are blocked). The web API validates
the mode against `FALLBACK_MODES`, applies it with `actuator.configure()` and broadcasts an
`actuator` event; the dock's switcher posts it with the lease, so a cached stream frame is
acted on under the new policy and only the controlling tab may change it while leased.
`SwitchingActuator.configure()` forwards the mode immediately; leaving `takeover` sends a
`hide` that clears the parked point.

**Takeover cursor guard.** Only the command thread owns `lastSyntheticCursor` and
`parkedArea`. `Interrupted()` pauses when any mouse button is held (left, right, middle, X1,
X2) or when the pointer is inside the territory but not `Parked()`: within 6 px of the last
point the worker set, inside the same territory. `Borrow()` tracks every point it sets
(`moved`, each drag step, the drag end once `completed`) and a `pause` wrapper that marks
`userPaused`. Its `finally` calls `Rearm()`, which re-arms the current position only if it is
still parked and the run was not paused by the user, so a benign `Block(...)` keeps takeover
usable while a displaced pointer or held button is never adopted. `Snapshot()` reports
`parked` and `held`, and the JS status check applies the same rule.

**Atomic text.** `text` with `x`/`y` (or a Terra-grounded `reason`) is sent with
`clickFirst`, and `submit` adds Enter. UIA value writes and `WM_CHAR` cannot do both, so the
worker borrows: it clicks when the target is not already focused, waits 35 ms for the caret,
polls `FocusInside()` (focus anywhere within the target's top-level window), types with
`KEYEVENTF_UNICODE`, and re-checks focus, hit-test, held buttons and the pointer (2 px
tolerance for mixed-DPI layouts) before the characters and again before Enter. DeskDive gets
the same request as separate click, text and Enter steps.

Within one batch, flash-borrow keeps focus on the target while the next click or keystroke
follows at once, then restores it after the last one. A wait over 250 ms or a Terra lookup
ends the hold, so the user's own typing never lands in the borrowed window. A failure, stop,
backend switch or worker exit also hands focus back; a window the user switched to wins.

`SwitchingActuator` selects between the two at observation boundaries only, never between a
status check and an action. A stop halts the task in flight; it is not a latch, and the next
task resumes the backend. Pause is the session lock's job.

## Voice

A voice adapter turns a provider's realtime protocol into one event stream: transcripts,
audio, interruptions and tool calls. The five routes differ only in who answers and who acts:

| Route | Listens | Answers | Acts |
| --- | --- | --- | --- |
| `realtime_butler` | realtime model | realtime model, may ask the planner | sub-brain |
| `vision_stream` | realtime model, which also sees live frames | realtime model, may ask the planner | realtime model through `fast_act` (Terra grounds clicks and drags), optionally as a continuous autopilot run, or the sub-brain |
| `conversation` | standalone ASR or realtime transcription | planner, optionally read by MiMo | planner's tools |
| `direct_subbrain` | realtime model | realtime model | sub-brain |
| `escort_only` | nothing | planner, optionally read by MiMo | planner's tools |

With DashScope, `conversation` + `mute` or `mimo` streams 16 kHz PCM to standalone ASR
at `/api-ws/v1/inference` (`voice.asrModel`, default `paraformer-realtime-v2`). A hold
produces one prompt after release. Open-mic mode forwards each final with the negotiated
silence window so the browser waits only for the remainder. Native realtime speech and
Gemini Live keep their realtime connections.

`lib/session-lock.js` binds voice and desktop control to one conversation and one browser
tab. Pausing keeps the binding and stops input; closing the tab releases it after a 10 s
grace period; an emergency stop from any tab releases it at once.

## Live vision stream

In `vision_stream` the realtime model sees the screen itself, so a simple interaction no
longer waits for a sub-brain round trip.

```
 actuator ──frame──▶ VisionStreamPump ──JPEG──▶ realtime model ◀── [自动驾驶] pulse (autopilot)
                                                     │ fast_act (target in reason, x/y optional)
                                                     ▼
 actuator ◀──one action── orchestrator.actFast ──click/drag──▶ subBrain.groundPoint (Terra, one frame)
```

**`VisionStreamPump`** (`lib/vision-stream.js`) runs one capture at a time at 0.5, 1 or 2 FPS
while the lock is held, unpaused, on this route, and the socket is live. A frame is at most
768×432 by default and is captured without UIA. Changing the frame rate reschedules the same
pump; changing the route, pausing, stopping voice, a socket error and shutdown stop it. An
aborted capture may finish late, but its frame is dropped: it never reaches a replacement
socket or the telemetry. A frame is skipped while a desktop task holds the mutex, and
withheld while the physical pointer is on the secondary display. A capture failure is retried
three times with backoff before the pump stops; a lost lease or socket stops it at once. A
spoken stop stops the pump before the actuator and restarts it once the stop has settled.
Status and the `vision` server-sent event carry counters only (rate, frames sent, last size
and capture time), never the image, and neither starts an idle actuator.

**DashScope audio-first rule.** DashScope rejects an image appended to a buffer that holds no
audio (`Error append image before append audio.`). The adapter therefore prepends 100 ms of
silence to the first image of every buffer, and tracks when that is needed again: after a
clear, a manual commit, a server-side commit, and the rejection itself, which is treated as
recoverable. Gemini Live takes frames as `realtimeInput.video` and needs no primer.

**`fast_act`** is the route's own tool: one action per call, with normalized coordinates.
`orchestrator.actFast` validates it with the same schema as a sub-brain batch, then runs a
single step with no multi-step sub-brain loop and no UIA. It reuses the pump's latest frame when that frame
is under three seconds old and belongs to the same owner, monitor and actuator; otherwise it
captures one. A command that arrives during a frame capture waits for it instead of
reporting busy. The safety preflight, the envelope check, the session lock and the territory
guards are the ones every other action passes through. The route keeps `run_desktop_task`,
`stop_desktop_task` and `ask_main_brain` for anything that needs more than one action.

**Terra grounding.** With `visionTargeting: "terra"` (the default) a `click` or `drag` whose
`reason` names a target is a targeting request, not yet an executable action:
`fastActions()` validates any supplied hints but leaves absent coordinates absent. Before
dispatch, `actFast` calls `subBrain.groundPoint()` with that one frame, the hint and the UIA
controls already on the frame. The call uses the sub-brain's live provider and model with
`reasoningEffort: "none"` and `maxTokens: 256`, and the reply must be one JSON object
(`{"found":true,"x","y"}`, `{"found":true,"from","to"}` or `{"found":false,"reason"}`). Like
`parseDecision()`, the parser takes the text from the first `{` to the last `}`, so a Markdown
fence or brief prose is tolerated, but truncated, ambiguous or extra-field output is never
repaired and counts as not found. The grounded point then passes the normal schema and
safety preflight, and the actuator state is re-read: a scene change while the model was
thinking returns `interrupted` instead of moving the point onto a new picture. The voice
adapter reads `visionTargeting` from the live session lock on every call, so
`/lock/options` switches between Terra and `direct` on the next `fast_act` without touching
the socket. Direct mode, `move`, `scroll`, `key`, untargeted `text` and clicks without a
named target keep their own coordinates; `text` with a `reason` or coordinate hint is
grounded like a click.

**Autopilot loop.** `start_autopilot(goal, max_steps?)` (offered only on this route and only
when the orchestrator can act) turns the turn-based model into a continuous assistant. The
adapter keeps one run: `step`, `actions`, `maxSteps` (`0` = unlimited by default; or clamped to `voice.autopilotMaxSteps`,
`0–10000`, when a spoken or configured cap applies) and a miss counter. When the adapter is quiet (no user speech, open response, tool,
batch, pending update or queued call) after a completed response or a `fast_act` batch,
`#continue` schedules one pulse after `autopilotIntervalMs` (150–2000 ms). The pulse asks the
web API for a fresh frame (`VisionStreamPump.captureNow`), then injects an
`[自动驾驶 第 n/N 步]` text turn; the model answers with `fast_act` or `finish_autopilot`.
`max_steps: N` pulses steps 1..N: the run ends when `actions` reaches N or the step counter
passes N, with one notice. Programmatic turns go through `#speakInternal`, never the public
`speak()`, and `#announce` frees the update slot again if the send fails, so a dead socket
cannot wedge background results.

Every stop path (user speech, a typed command, stop command or tool, the dock's stop button,
pause, release, route change, emergency stop, cursor entry, a stopped or stale feed,
`needs_confirmation`, three misses, socket error, voice stop and disposal) clears the timer,
bumps the stop epoch and sets `awaitUser`. Calls captured before the stop carry the old epoch;
calls captured while `awaitUser` is set, or streamed by the response that was open when the
run stopped, carry a fence. Both are answered `interrupted`. `awaitUser` clears only on a new
user turn: `input_audio_buffer.speech_stopped` or `.committed` (server VAD can emit the
reply's tool call before gummy transcription arrives), a manual commit, a non-stop final
transcript, or a typed `/voice/text` command, which also stops a running run. Gemini Live
has no VAD commit events, so its adapter closes a pending input transcript before emitting
any tool call.

**Click reticle.** `actFast` passes `sourceLabel` (`Terra` when grounded, `Fast` otherwise)
to the native actuator, which replaces it with `UIA` when UIA delivered the click. The overlay
draws a pulsing crosshair for clicks and drags labelled `Skywing · <source> · <action>`; only
those three sources reach the badge, and virtual `move` and `semantic` cursors carry the plain
`Skywing · move` label. Each label is measured and painted with its own disposable
`StringFormat.GenericTypographic` copy, and offscreen previews leave the GDI handle count
unchanged.

**Held keys.** A `key` action may carry `hold_ms` (0–5000). Only the native worker in a
borrowing mode (`flash-borrow`, `keep-focus`, `takeover`) implements it: window messages
cannot hold a key, so that path is skipped, and focusless mode and DeskDive report `blocked`.
The worker takes focus, gives the pointer back (or, in takeover, watches the parked pointer),
sends key-down, and polls about every 25 ms against a monotonic clock. It sends key-up
in reverse order from a `finally` block when the time is up, the pointer enters the
territory, focus leaves the target window, or the hold is cancelled. Cancellation is
cooperative. PowerShell dispatch is synchronous, so a reader thread keeps consuming the pipe
during a hold; a `cancelHold` line advances an epoch, and each command remembers the epoch it
was read at, so a late cancel can never affect the next command. A closed pipe counts as a
cancel. The host never kills the worker during a hold, because a killed process cannot run
its `finally` block: its timeout is extended by the hold, and shutdown closes the pipe
instead.

## Background main brain

On `realtime_butler` and `vision_stream` the realtime model delegates research, web search,
workspace files, code, DSH plugins / MCP / skills and multi-agent planning to the planner
through `ask_main_brain`. The planner runs in the bound DSH session, so everything the
session can do (tools, plugins, sub-agents) is available to it.

```
 realtime model ──ask_main_brain──▶ voice adapter ──bridge.ask──▶ mainBrain (web-api.js)
        ▲  dispatched (at once)          │                              │ sessionController.prompt
        │                                │                              ▼   (mode: queue)
        │                                │                        DSH session (planner)
        │                                │                              │ session/event · llm/stream
        └── [后台主脑结果] at a quiet ◀───┴──── done / timeout / … ◀──────┘
            boundary
```

**Async dispatch.** With `mainBrain.asyncDispatch` (default on) the adapter answers the tool
call with `status: "dispatched"` immediately and keeps one background `AbortController`. A
second request while it runs gets `busy`. The result is queued (five newest kept) and spoken
into the realtime session as one bounded, untrusted-data update. `#flushBackground` sends it
only when the user is not speaking, no response is open, no update is already in flight, and
no foreground tool or batch is running. `response.created` hands gating to the open response
and clears `userSpeaking` and `updateSent`, so a missed `speech_stopped` cannot wedge the
queue; if sending fails the update goes back to the head of the queue. Gemini Live ends an
interrupted turn without `turnComplete`, so its adapter closes the open response with a
`cancelled` `response.done` on `serverContent.interrupted`. Stop commands, `cancel_tool`,
pause, exit, route changes and voice errors abort the task, and a late answer is dropped.
With async dispatch off the call waits, as before, inside the tool.

**Receipt.** `mainBrain` owns at most one waiter. Two inputs can answer it:

1. The `llm/stream` tap in `lib/index.js`, which claims the waiter when a stream for the
   bound session opens. A stream that ends in a tool step only drops its preamble and waits
   for the next one. A claimed stream is never narrated by MiMo: the realtime model will
   summarize the answer and that summary is what gets spoken.
2. The global `session/event` subscription. DSH 0.3 publishes `{ type, seq, time, data }`
   with `data.message.content` blocks (`text`, `reasoning`, `tool-call`) and `turn/end`
   carrying `data.reason.kind`. Once the session reports native events, the waiter accepts
   output only after the `user/message` that carries its own request, so a turn already in
   flight when the prompt was queued is never taken for the answer. An assistant step with a
   `tool-call` resets the text, so only the final answer is reported. `aborted`,
   `interrupted` and `forked` end the request as interrupted; `error` and `blocked` as
   unavailable. Legacy bridges that put the payload on the event itself, or send
   `turn/abort` and `turn/error`, still work.

The web API mirrors the adapter's `main_brain_bg` state for the owning tab and replays it to a
reconnecting tab. Pause, release, a route change and a voice stop or error reset it to idle,
so a stale "running" badge never survives the task.

**Session defaults.** **New control session** creates the DSH session in
`mainBrain.cwd` (an absolute path, preferred) or `mainBrain.workspaceId`, falling back to the
first registered workspace. It then applies `provider` / `model` / `reasoningEffort` through
`sessionController.selectModel` and the title through `rename`; either failing keeps the DSH
default and posts a notice. Existing sessions are never changed. The timeout is
`mainBrain.timeoutSec` (10–1800 s, default 300).

## Activity recorder

`lib/recorder.js` (`SessionRecorder`) keeps a full, private history of each control session.
`lib/web-api.js` owns one instance and a single `trace(entry)` funnel; every source feeds it:

| Source | Entries (`kind`) |
| --- | --- |
| Voice subscription (only while the lease is held) | final user transcripts and complete assistant replies (`transcript`), autopilot (`autopilot`), background lifecycle (`main_brain`), `notice` / `error` / `state` / `barge_in` and voice error, notice and failed-stop action lines (`system`) |
| Main-brain bridge (`createMainBrain`) | one request and one result with the full reply (`main_brain`), for async and sync dispatch alike |
| Orchestrator `onTrace` | observations, sub-brain thoughts (`thought`), Terra grounding, each action's delivery and outcome, task results (`action`) |
| Voice adapter `setRecorderTrace` | spoken stop commands and tool receipts that never reach the transcript stream |
| `lib/index.js` main-session tap | the bound conversation's reply in Conversation mode |
| Lock subscription, routes | lock acquired, paused, resumed, mode changed, emergency stop, typed commands |

A lease opens a log; release, dispose, a new session ID, disabling the recorder or changing
its folder close it with a final `Session ended` entry. Assistant deltas are buffered and
flushed once per reply at `response_done`, barge-in, voice idle or error, pause, mode change,
voice stop and dispose, while the voice session's own key redactor is still available.
Without a lease or an explicit owner, `trace` only continues an open log and never starts
an orphan one.

Each log is a pair created exclusively (`ax`, mode `0600`; Windows applies the parent's ACL) in a `0700` folder: `<id>.jsonl`
starts with a `meta` line, then one `{ seq, at, kind, role, title, text, detail }` row per
entry; `<id>.md` holds the same rows as Markdown. Descriptors stay open for appends, so the
path cannot be swapped mid-session; if the second file cannot be created, both are closed and
removed. Every string is scrubbed (control characters, saved secrets, the voice session's
key, credential patterns, data URLs and long base64), private fields become `[redacted]`,
media fields and buffers are dropped, text is capped at 16000 characters and detail strings
at 4000. A write failure releases the log and the next event retries; recording never throws
into voice or desktop work.

The folder is `recorder.dir` (absolute, validated like workspace paths) or
`<DSH_HOME>/skywing/logs`. `GET /skywing/api/logs` lists sessions, or searches across them
when any trimmed `q` / `kind` / `sessionId` / `from` / `to` is present (newest first, ties
broken by log ID and `seq`); `GET /skywing/api/logs/read` pages one log or returns its
Markdown, regenerated from the JSONL if the `.md` file is missing. Reads re-check that the
file is a regular, singly linked file and that the opened descriptor matches it, and work
while the session is still recording. The **Logs** tab in `client.js` drives both endpoints;
the live voice console keeps the latest 200 lines.

## Host and browser

`lib/web-api.js` serves `/skywing/api/*` from the DSH web server: settings, status, the
lock, voice control and one server-sent event stream per tab. `client.js` registers these
slots, in this order:

| Slot | What it shows |
| --- | --- |
| `plugins.bundle.config`, `settings.section` | The settings panel |
| `conversation.input.right` | The composer button |
| `conversation.input.dock` | The live control dock above the composer |
| `settings.section.icon` | The mark beside the settings entry |
| `main` + `sidebar.panellist` | The standalone page under the sidebar "More" menu |

The last three need a host with scoped service injection (DSH 0.3.0+); older hosts get the
first four. One runtime per tab owns the event stream and the microphone, and every view
subscribes to it, so switching conversations never reopens either.

## Configuration

Settings resolve in this order, later wins: built-in defaults, the plugin row in DSH,
`<DSH_HOME>/skywing/config.json`. `enabled` and `allowedWorkspaces` always follow the plugin
row. Credentials live apart in `<DSH_HOME>/skywing/secrets.json` and are never returned by
the API. Saved settings apply at the next observation or voice connection; nothing needs a
restart. `recorder.enabled` and `recorder.dir` apply immediately (flat `recorderEnabled` /
`recorderDir` plugin-row fields are accepted too).

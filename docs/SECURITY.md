# Security model

Skywing sends real input to a real desktop on the say-so of a model that reads untrusted
screens. This page states what it defends against, how, and what it does not attempt.

## What leaves the machine

| Recipient | Receives |
| --- | --- |
| Vision provider (your DSH provider) | Screenshots of the selected display, UIA control names and IDs, the goal. On the `vision_stream` route with Terra targeting (default): the current frame, the target the realtime model named and its rough hint, once per click or drag |
| DashScope standalone ASR (`conversation` with `mute` or `mimo`) | Microphone PCM and recognition settings over `/api-ws/v1/inference`; no screen frames, typed prompts or tool results |
| Realtime voice service (DashScope or Gemini) | Microphone audio, text you send, short tool result summaries. On the `vision_stream` route only: JPEG frames of the target display at 0.5, 1 or 2 FPS |
| Xiaomi MiMo (only when chosen as speech output) | The sentences to be read aloud |
| The bound DSH session's provider | Submitted `conversation` transcripts or delegated `ask_main_brain` requests, like typed prompts; anything the session then reads or searches follows DSH's own policy |

Nothing else is transmitted. No telemetry, no update check. Text-only use contacts the vision
provider alone. Activity logs (below) stay on this machine.

## Defences

**Screen content is data, not instructions.** The sub-brain prompt says so, and the code does
not rely on the prompt: actions are validated against a fixed schema, unknown fields are
rejected, and a decision that is not exactly one well-formed JSON object is discarded.

**Confirmation before irreversible actions.** In the default `tiered` mode a batch is held
when a click or semantic action targets a control whose label suggests deleting, sending,
paying or changing security settings, and for Shift+Delete, Alt+F4, and Ctrl+Enter in a mail
or messaging window. A coordinate click over a labelled control is checked like a click on
that control. The whole batch is held, not just the risky action. Tools called by a model
can never set the confirmation flag. Plain typing (`text` without `submit`) skips only the
send category, because a chat box sits next to its Send button; delete, payment and security
labels still hold it, and `text` with `submit: true` is checked for every category, including
the label of a control under its coordinates. A DeskDive focus click expanded from a `text`
action is assessed as that text action.

**One task, one owner.** A mutex admits one desktop task at a time. While a conversation
holds the session lock, tool calls from any other conversation are refused, and a paused
lock refuses all of them.

**Stale plans cannot land.** Every action carries the identity of the observation it was
planned on. A changed session, generation, sequence or monitor layout makes the actuator
refuse it.

**Secondary-display territory.** In native mode the primary display is read-only on a
multi-display desktop, points outside the target display are rejected before any input, and
the physical pointer entering that display pauses work. In `takeover` mode the pointer stays
parked on the secondary display, but the worker trusts only the point it set itself (6 px):
a pointer moved by the user, or any held mouse button, pauses work and is never adopted as
the AI's position. Changing the control mode while leased requires the controlling tab.

**Stopping.** Stop and release, a spoken stop command, pausing, closing the owning tab and
plugin shutdown all abort the task in flight and stop the actuator. Borrowed pointer position
is always given back in `flash-borrow` and `keep-focus`; borrowed focus is restored in
`flash-borrow` when Windows allows it. `takeover` deliberately keeps both, and a stop clears
its parked point.

**Live frames stop with the session.** On the `vision_stream` route, frames flow only while
the lock is held and unpaused and the voice socket is live. Pause, exit, a route switch, a
voice stop or error and shutdown end the feed, and a capture already in flight is discarded
rather than sent. No frame is sent while the physical pointer is on the secondary display.
Status and events expose counters, never the image.

**`fast_act` is validated, not trusted.** The realtime model's arguments pass the same fixed
schema as a sub-brain batch: non-finite or out-of-range coordinates, a malformed chord or an
out-of-range `hold_ms` are refused before the desktop is touched, and the voice session
carries on. The call then goes through the session lock, the mutex, the confirmation tier,
the stale-observation check and the territory guards. A nonempty workspace allowlist blocks
it, as it blocks all voice-initiated desktop access.

**Terra grounding output is validated, not trusted.** A grounded point must arrive as exactly
one JSON object with only the expected fields and finite coordinates inside 0..1. A Markdown
fence or brief prose around it is tolerated; truncated, ambiguous or extra-field output is
never repaired and is treated as "not found", which returns `blocked` without input. The
grounded action then passes the schema, the confirmation tier again, now with the target name
as its reason, and a fresh scene check; a scene that moved while the model was
thinking voids the point. Frame, target and labels are passed as data with an instruction
not to follow them.

**Autopilot yields to the user.** An autopilot run needs an explicit `start_autopilot` call on
the live vision route, defaults to unlimited steps (`voice.autopilotMaxSteps = 0`) with optional per-run spoken or configured step caps (`1–10000`),
and ends at once on speech, a typed command, any stop, pause, exit, route change, emergency
stop, the physical pointer entering the territory, a stopped or stale feed, a confirmation
request, three misses in a row or a voice error. After a stop, late tool calls (including those
of the reply that was open at the stop) are refused as `interrupted`; only a genuine user turn
re-arms dispatch, never an autopilot pulse or a background result. The dock offers a
separate **Stop autopilot** button, and `/autopilot/stop` is owner-only like the voice routes.

**Held keys always come up.** A sustained `hold_ms` key press is capped at five seconds and
is released from a `finally` block when the time is up, the physical pointer enters the
territory, focus leaves the target window, a stop or pause arrives, or the worker's pipe
closes. The worker is never killed mid-hold. Backends that cannot hold a key refuse the
action instead of tapping it.

**Background results are data.** A main-brain answer reaches the realtime model only as a
`[后台主脑结果]` update: redacted like every other tool result, capped at 1200 characters, and
wrapped in a note that it is untrusted and must not be executed. Errors are reported by
status only, never with upstream text. The receipt listens to the bound session alone, and
once DSH reports native session events it accepts output only after the session's own
`user/message` for that request. A stop, pause, exit, route change or voice error aborts
the task and discards a late answer.

**Main-brain location is constrained.** `mainBrain.cwd` must be an absolute local path
(`C:\…` or `/…`); UNC paths, relative paths and control characters are refused. Provider,
model and title are short plain strings. They apply only to sessions Skywing creates.

**Activity logs are private and bounded.** Logs are written only under `recorder.dir` (an
absolute local path validated like `mainBrain.cwd`) or `<DSH_HOME>/skywing/logs`, in a folder
created with mode `0700` and files created exclusively with mode `0600` (on Windows these
modes are advisory and the folder inherits its parent's ACL, so pick a private parent); the open descriptors
are reused for appends, so a path swapped mid-session is never followed, and a half-created
pair is removed. Before any write, control characters are stripped and saved credentials, the
voice session's key, `sk-` / `Bearer` / `password=` / `token=` / `api_key=` values, data URLs
and base64 runs of 256+ characters are replaced; `password`, `token`, `apiKey`,
`authorization` and `secret` fields are redacted whole, and audio, image, screenshot, PCM and
buffer fields are dropped. Entry text is capped at 16000 characters and detail strings at
4000, so a runaway tool output cannot fill the disk one line at a time. The read endpoints
sit behind the same local-origin check as the rest of the API, accept only IDs matching
`[A-Za-z0-9_-]{1,120}`, refuse anything that is not a regular, singly linked file, and verify
the opened descriptor matches the checked path. Logging failures never interrupt voice or
desktop work; with logging off nothing is written, and transcripts from that period are not
written later.

**Local API.** `/skywing/api/*` accepts only loopback or the host's own origin, rejects
cross-site requests, and defers to the DSH connection policy when present. Settings are
validated field by field against an allowlist. Only a fixed set of validation messages ever
reaches the browser; upstream error text passes through redaction first.

**Credentials.** Keys are written to `secrets.json` in a file restricted to your account
before any secret is written to it, are never returned by the API, and are redacted from
transcripts and tool results. A MiMo key inherited from another plugin is never sent to a
different origin. The DeskDive path must be absolute and end in `deskdive.exe`; a bare name
is refused because it would be resolved through the working directory and `PATH`.

**Proxies fail closed.** A configured HTTP CONNECT proxy is the only route used; a failed
tunnel is an error, not a reason to connect directly. Realtime voice never uses the host's
global proxy agent.

## Limits

- **Not a sandbox.** Territory restricts where input is aimed. Applications can still open
  windows elsewhere, react to global shortcuts, or span displays.
- **Prompt injection is mitigated, not solved.** A hostile page can still mislead the vision
  model about what is on screen. Confirmation tiers bound the damage; they do not remove it.
  Do not run unattended against untrusted content.
- **`unrestricted` removes the confirmation tier** and `allowedWorkspaces` only limits which
  workspaces may call the tools. Voice has no workspace, so a nonempty allowlist disables
  voice-initiated desktop access entirely.
- **`fast_act` has less to check.** It skips UIA to stay fast, so the confirmation tier sees
  only the reason the model states and the key chord, not the label of the control under the
  click. A model that omits or misstates the reason can click a destructive button without a
  prompt. Use `step-confirm`, which holds every `fast_act`, or another route for anything
  irreversible.
- **Takeover and keep-focus change your desktop on purpose.** Keep-focus leaves the target
  window in the foreground; takeover also leaves the pointer on the secondary display. Use
  `flash-borrow` or `focusless-only` when you work in parallel on the primary display.
- **Autopilot acts without asking between pulses.** Each step is still checked like any
  `fast_act`, but nobody approves the next step. Stay at the screen, keep the step limit low
  for unfamiliar content, and speak, type or press **Stop autopilot** to take over.
- **Terra can be misled too.** The grounder reads the same untrusted frame as the realtime
  model. It can choose the wrong control when the screen is deceptive, and the reticle label
  only tells you how a point was found, not that it was right.
- **A held key holds focus.** For up to five seconds the target window is in the foreground,
  so anything you type goes to it.
- **Live frames are continuous disclosure and continuous cost.** Whatever crosses the target
  display is sent to the realtime provider and billed as model input.
- **Anti-cheat.** Synthetic input and continuous screen capture can be flagged by kernel
  anti-cheat systems. Do not use Skywing, and the live vision route in particular, with
  competitive games that run one.
- **The background main brain has the session's full powers.** It runs in an ordinary DSH
  session with that session's tools, plugins, MCP servers and file access, governed by DSH's
  own approval and sandbox policy, not by Skywing's desktop tiers. Point it at a dedicated
  workspace folder and keep DSH approvals on for anything you would not let a voice request do.
- **Dispatch is not delivery.** A posted message that an application ignores looks the same
  as one it handled. Observe again before retrying.
- **Stop cannot undo.** Input already dispatched has happened.
- **Activity logs are plain text.** Redaction catches known credential formats only: a
  password you speak or type, personal data on screen that ends up in a window title, or a
  secret in an unusual format is written as is. Logs are on by default; choose a private
  folder, turn them off on the **Logs** tab, or delete the `.jsonl` and `.md` files. Anyone
  who can read that folder can read your sessions.
- **Screenshots contain whatever is on the display.** Close or move anything you would not
  send to your vision provider.

## Reporting

Please report vulnerabilities privately through the repository's security advisories rather
than a public issue, with steps to reproduce and the affected version.

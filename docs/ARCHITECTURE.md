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
3. *flash borrow*: move the real pointer or focus, act, and put both back.

On a multi-display desktop the primary display is read-only. The physical pointer entering
the secondary display pauses work and hides the virtual cursor.

`SwitchingActuator` selects between the two at observation boundaries only, never between a
status check and an action. A stop halts the task in flight; it is not a latch, and the next
task resumes the backend. Pause is the session lock's job.

## Voice

A voice adapter turns a provider's realtime protocol into one event stream: transcripts,
audio, interruptions and tool calls. The four routes differ only in who answers and who acts:

| Route | Listens | Answers | Acts |
| --- | --- | --- | --- |
| `realtime_butler` | realtime model | realtime model, may ask the planner | sub-brain |
| `conversation` | realtime model (transcription) | planner, optionally read by MiMo | planner's tools |
| `direct_subbrain` | realtime model | realtime model | sub-brain |
| `escort_only` | nothing | planner, optionally read by MiMo | planner's tools |

`lib/session-lock.js` binds voice and desktop control to one conversation and one browser
tab. Pausing keeps the binding and stops input; closing the tab releases it after a 10 s
grace period; an emergency stop from any tab releases it at once.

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
restart.

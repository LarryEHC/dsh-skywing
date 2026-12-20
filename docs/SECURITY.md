# Security model

Skywing sends real input to a real desktop on the say-so of a model that reads untrusted
screens. This page states what it defends against, how, and what it does not attempt.

## What leaves the machine

| Recipient | Receives |
| --- | --- |
| Vision provider (your DSH provider) | Screenshots of the selected display, UIA control names and IDs, the goal |
| Realtime voice service (DashScope or Gemini) | Microphone audio, text you send, short tool result summaries |
| Xiaomi MiMo (only when chosen as speech output) | The sentences to be read aloud |

Nothing else is transmitted. No telemetry, no update check. Text-only use contacts the vision
provider alone.

## Defences

**Screen content is data, not instructions.** The sub-brain prompt says so, and the code does
not rely on the prompt: actions are validated against a fixed schema, unknown fields are
rejected, and a decision that is not exactly one well-formed JSON object is discarded.

**Confirmation before irreversible actions.** In the default `tiered` mode a batch is held
when a click or semantic action targets a control whose label suggests deleting, sending,
paying or changing security settings, and for Shift+Delete, Alt+F4, and Ctrl+Enter in a mail
or messaging window. A coordinate click over a labelled control is checked like a click on
that control. The whole batch is held, not just the risky action. Tools called by a model
can never set the confirmation flag.

**One task, one owner.** A mutex admits one desktop task at a time. While a conversation
holds the session lock, tool calls from any other conversation are refused, and a paused
lock refuses all of them.

**Stale plans cannot land.** Every action carries the identity of the observation it was
planned on. A changed session, generation, sequence or monitor layout makes the actuator
refuse it.

**Secondary-display territory.** In native mode the primary display is read-only on a
multi-display desktop, points outside the target display are rejected before any input, and
the physical pointer entering that display pauses work.

**Stopping.** Stop and release, a spoken stop command, pausing, closing the owning tab and
plugin shutdown all abort the task in flight and stop the actuator. Borrowed pointer position
is always given back; borrowed focus is restored when Windows allows it.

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
- **Dispatch is not delivery.** A posted message that an application ignores looks the same
  as one it handled. Observe again before retrying.
- **Stop cannot undo.** Input already dispatched has happened.
- **Screenshots contain whatever is on the display.** Close or move anything you would not
  send to your vision provider.

## Reporting

Please report vulnerabilities privately through the repository's security advisories rather
than a public issue, with steps to reproduce and the affected version.

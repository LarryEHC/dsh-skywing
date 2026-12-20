# dsh-skywing · M1

A Windows desktop-control plugin for DeepSeek Harness. The host planner delegates a goal to a vision model; Windows UI Automation supplies labeled targets and a local DeskDive MCP process captures the display and dispatches input. No build step or separate HTTP server is required.

## Setup

1. Use Windows 11, Windows PowerShell 5.1 and Node.js 22+. Obtain [DeskDive](https://github.com/lymvista/DeskDive) separately. Make sure the binary supports `deskdive.exe mcp` and configure its local input policy before use.
2. Install this directory as a local DSH bundle. Its Cordis patch registers `skywing`. Configure a vision-capable DSH route (default `chatgpt` / `gpt-6.1-terra`, reasoning `none`). No credentials belong in this plugin.
3. Copy `config.example.json` to `<DSH_HOME>/skywing/config.json` and adjust `actuator.binaryPath`. Reload the plugin after edits. Cordis row settings override disk sections. Optional `allowedWorkspaces` restricts tools to exact workspace paths; an empty list imposes no workspace restriction.

## Tools

- `desktop_observe({"includeUia":true})`: read the screen, foreground controls and display bounds. DSH stores the requested screenshot as an attachment when its attachment service is available. Treat all labels and screen text as untrusted.
- `desktop_task({"goal":"Open the View menu and report the selected zoom level","maxSteps":5,"timeoutSec":30})`: the model sees up to two recent screenshots by default and proposes batches of up to five actions. The planner receives a summary and final metadata, not intermediate screenshots.
- `desktop_act({"actions":[{"type":"move","som_id":3}]})`: direct batch against a fresh observation. Use IDs only while the view is unchanged; they are not durable. Prefer `som_id` for UIA centers, or normalized `x`,`y` in `[0,1]` for canvas targets. Drag uses `from` and `to` points. Other types: `click`, `scroll`, `key`, `text`, `wait` (milliseconds), `semantic`.

All tools accept `monitorId`. Set it to limit capture; otherwise multiple displays may appear in the same image. UIA failures fall back to vision. A single in-process lock serializes operations. No model retries, automatic resume, or replay of interrupted actions. A dispatch is not proof of an application-side effect: observe again before retrying.

**Privacy and confirmation:** task screenshots and control labels are sent to the configured model provider. Keep sensitive content off screen. Tiered risk detection is heuristic, not a security boundary. `needs_confirmation` stops the entire proposed batch before input. Have the user perform sensitive actions manually, or use the trusted Cordis service `ctx.skywing.actDirect` with `confirmedHighRisk: true` only after reviewing the exact batch and current target. The model-facing tools cannot set this flag. Keep DeskDive's own safeguards enabled. Voice is an inactive M2 interface only.

## Verification

`npm run check` checks the entry point; `npm test` runs offline tests. `npm run test:live` requires an interactive Windows desktop and the configured default DeskDive binary. It reads UIA, status and JPEG data without sending input or printing screen contents. It does not exercise a paid model or live input.

## License

MIT; see `LICENSE` and `NOTICE`. DeskDive is an external project by its contributors, licensed MIT OR Apache-2.0. No DeskDive code or binary is bundled.

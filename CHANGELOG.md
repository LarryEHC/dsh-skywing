# Changelog

All notable changes to `dsh-skywing` will be documented in this file.

## [0.1.3] - 2026-12-26

### Fixed
- **Hold-to-talk single prompt per hold (`lib/voice-dashscope.js`, `client.js`)**: standalone DashScope ASR now buffers finalized clauses plus the post-release tail and emits one combined prompt on `task-finished` (with a 1,200 ms stable-final fallback timer that cancels if speech resumes).
- **Immediate spoken emergency stop on partials (`lib/voice-dashscope.js`)**: standalone ASR checks partial transcripts for stop commands (`别点了` / `停止`) before waiting for `sentence_end`, absorbing any revised final without double-triggering.
- **Accurate open-mic `silenceMs` & 60 s cut protection (`lib/voice-dashscope.js`, `client.js`)**: caps toggle-mode server VAD at 800 ms and credits only actually observed unchanged-text silence (≤ 800 ms), so normal pauses match the configured `silenceMs` without double-counting and Paraformer's 60-second forced segment cuts still receive the full client-side stitching window instead of sending prematurely.
- **Standalone ASR handshake watchdogs (`lib/voice-dashscope.js`)**: adds 9 s `task-started` and 6 s `task-finished` timeouts so silent sockets cleanly transition to `error` and allow restart instead of stalling.
- **Hygiene & docs**: adds `voice.asrModel` to `config.example.json`, derives DeskDive `clientInfo.version` from `package.json`, documents the standalone ASR endpoint in `docs/ARCHITECTURE.md` and `docs/SECURITY.md`.
- **Tests**: **277 / 277** passing across all 12 offline suites.

## [0.1.2] - 2026-12-24

- DashScope `conversation` with `mute` or `mimo` now uses the official, billed standalone real-time ASR service instead of an idle Omni session. Choose `voice.asrModel` in Voice settings (default `paraformer-realtime-v2`, or `fun-asr-realtime`, `gummy-realtime-v1` or a custom ID).
- PCM is sent as masked binary WebSocket frames after `task-started`. Push-to-talk finishes the task on release and reconnects on demand for the next turn. Open-mic silence stitching, native realtime output and Gemini Live remain available.

## [0.1.1] - 2026-12-21

### Fixed
- **Conversation mode anti-premature-send silence stitching (`client.js`, `lib/voice-dashscope.js`)**:
  - In `conversation` + `toggle` (open-mic) + `autoSend: true` mode, finalized clauses from upstream ASR (`gummy-realtime-v1`) are now held for the remaining configured `silenceMs` window instead of dispatching mid-sentence on ~0.8–1.2 s semantic pauses.
  - Added lightweight `speech_state` VAD notifications (including under `bargeInMode: 'manual'`, without cluttering `status().events` or activity logs) so resuming speech immediately freezes the countdown, and a stray cough without new text cleanly re-arms it.
  - Consecutive clauses stitch seamlessly (no extra spaces between CJK text; space inserted between ASCII words) with live Dock preview (`等待停顿拼接…` / `Waiting to send…`).
  - Spoken stop commands (`barge_in` with `stop: true`), pause, exit, route switch, and voice errors immediately discard buffered text; push-to-talk (`hold`) keeps 0 ms release dispatch.
- **Automated npm Trusted Publishing**: added `.github/workflows/publish.yml` (OIDC + SLSA provenance on GitHub Release).
- **Tests**: 256 / 256 passing across all 11 offline suites (+2 regression tests covering client stitching & `speech_state`).

## [0.1.0] - 2026-12-21

Initial open-source, maintainable release (MIT).

### Best Current Positioning
- **Real-time Voice Front-End for DeepSeek Harness (DSH)**: `conversation` (Conversation + Control) with DashScope `gummy-realtime-v1` streaming ASR + DSH main brain + optional free Xiaomi MiMo TTS / mute + push-to-talk (`left Ctrl` / `Esc`) + full redacted JSONL/Markdown activity logs; plus `realtime_butler` with asynchronous background main-brain dispatch.
- **Experimental Desktop Control**: Trinity 3-layer split (DSH Planner / Vision Sub-Brain + UIA / Actuator) with DeskDive MCP and an experimental built-in Windows PowerShell 5.1 + C# secondary-display worker.

### Included Features
- **Five voice routes**: `conversation`, `realtime_butler`, `vision_stream`, `direct_subbrain`, `escort_only`; DashScope Qwen Omni Realtime and Gemini Live over zero-dependency RFC 6455 WebSocket + HTTP CONNECT proxy.
- **Xiaomi MiMo narration**: free TTS mouth with per-sentence playback and instant barge-in cancellation.
- **Background main-brain staff**: async dispatch (`ask_main_brain`) with quiet-boundary result injection and dedicated workspace/model settings.
- **Full activity logs & search**: automatic redacted JSONL + Markdown recording with configurable directory, in-app Logs search/paging, and Markdown export.
- **Experimental dual-monitor actuator**: four control modes (`flash-borrow`, `keep-focus`, `takeover`, `focusless-only`), physical cursor priority guard, atomic click+type+submit, batch focus hold, Win11 Notepad/WinUI detection, owned-popup keyboard tolerance, explicit scroll-notch sign, and dynamic truthful voice identity.
- **Verification**: 11 offline test suites (**254 / 254 passing**), zero build step, zero runtime npm dependencies, plus [docs/BENCHMARK-20.md](./docs/BENCHMARK-20.md) for structured real-desktop regression scoring.

### Known Issues & Honest Limitations
- **Secondary-display territory is experimental and still has significant issues**: Windows foreground locks, mixed-DPI jitter, popup/IME races, and occasional `Cursor unavailable` blocks still cause friction compared to single-screen native tools.
- **Vision sub-brain limitations**: stateless 2-frame history (no multi-turn reflection), 720p downscaling from 4K, UIA `som_id` centers hitting item cards rather than small `+` buttons, occasional duplicate clicks on slow UI transitions, and batch coordinate drift on dynamic pages.
- **`conversation` free-talk early submit**: DashScope `gummy-realtime-v1` may emit `completed` on ~0.8–1.2 s pauses before `silenceMs` (e.g. `2500ms`) expires; use **Push-to-talk (left Ctrl)** or disable **Auto send** until client-side silence stitching lands in `v0.1.x`.
- **Runtime & safety**: built-in worker compiles C# via PowerShell 5.1 `Add-Type` at startup; safety checks are regex-based; tested mainly on Windows 11 dual-4K @ 175% with no OSWorld/WindowsAgentArena score yet.

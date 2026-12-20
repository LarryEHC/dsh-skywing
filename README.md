# dsh-skywing · M2

## 中文 · 设置与使用

Skywing 将文字和语音任务交给同一个桌面执行器。DSH 视觉模型（小脑）根据截图与 Windows UI Automation（UIA）控件判断下一步，DeskDive 在本机执行。语音服务负责听、说与调用工具，不负责猜测屏幕坐标。无需打包前端、安装 WebSocket 依赖或启动独立 HTTP 服务。

### 1. 安装与文字控屏

1. 使用 Windows 11、Windows PowerShell 5.1 和 Node.js 22 以上。单独安装 [DeskDive](https://github.com/lymvista/DeskDive)，确保支持 `deskdive.exe mcp`，先配置本机输入许可和安全策略。
2. 将此目录安装为 DSH 本地插件包，启用后打开 **设置 → Skywing 控屏与语音**，或进入插件详情的配置页。两个入口共用同一份设置。
3. 在 **小脑与控屏设置** 选择 DSH 已注册渠道（如 `chatgpt`、`codex-link`、`codex-link-2`、`antigravity`、`qianwen`、`mag-chat`）与支持截图的视觉模型。列表不完整时手填 ID。默认 `chatgpt` / `gpt-6.1-terra` / `none`。思考档位可选 `none`、`low`、`medium`、`high`，能否使用取决于渠道。
4. 填写本机 DeskDive 程序绝对路径，设置屏幕（全桌面或单屏）、UIA、每批动作数（1–10）和步数上限（1–50）。建议保留 `tiered` 分级确认；`step-confirm` 每步确认，`unrestricted` 会削弱保护。保存后下次任务生效，不需重启 DSH。
5. **只使用 M1 文字模式**：不填语音凭据、不开启语音即可。尝试 `desktop_task({"goal":"查看当前窗口标题，不执行操作","maxSteps":2})`。不产生实时语音费用，视觉模型仍按渠道计费。

配置写入 `<DSH_HOME>/skywing/config.json`，默认目录为 `~/.dsh/skywing`。也可参考 `config.example.json`。已保存的嵌套设置优先于 Cordis 默认值；显式行级 `enabled`、`allowedWorkspaces` 限制仍保留。工作区白名单逐项精确匹配，空数组表示不限制；语音入口没有可信会话目录，因此白名单非空时禁止语音执行与观察。

### 2. 实时语音服务（二选一）

- **百炼 DashScope**：选择 `dashscope-qwen-omni-realtime` 和北京或新加坡，使用对应区域 API Key。默认 `qwen3.8-omni-flash-realtime`，请设置工作空间 ID；未填时尝试从 `D:/DSHDownload/Work/tools/deskdive/qwen38-realtime.toml` 读取 `workspace_id`，未找到则使用通用端点，3.8 可能无法连接。也可选 `qwen3.5-omni-flash-realtime`（无需工作空间 ID）、`qwen3.5-omni-plus-realtime`、`qwen-omni-turbo-realtime` 或手填模型。音色有 Cherry、Tina、Ethan。百炼始终直接连接，不走 Gemini 代理。密钥读取顺序：独立凭据文件中的 `dashscopeApiKey` → 真实用户目录 `~/.config/deskdive/env` 的 `dashscope` → 环境变量 `DASHSCOPE_API_KEY`。
- **Gemini Live**：选择 `gemini-live`，填写 Google AI Studio 的 Gemini API Key。预设 `gemini-4-live`、`gemini-2.5-flash-native-audio-preview-09-2025`、`gemini-live-2.5-flash-preview`，也可手填账号可用的 Live 模型。预设不保证当前区域或账号有权限。密钥读取顺序：独立凭据文件中的 `geminiApiKey` → `GEMINI_API_KEY`。可选 HTTP CONNECT 代理（如 `http://127.0.0.1:18002`，不支持内嵌用户名或密码）；留空直连。配置代理后若隧道失败，不回退直连。

密码框留空保留密钥；新密钥只写入限制为当前用户访问的 `<DSH_HOME>/skywing/secrets.json`，不写入普通配置，不回显。不要把凭据放在模型名或 URL 中。选择服务和模型后先保存；正在运行的语音连接需停止再开启。**运行状态与诊断 → 测试连接** 只验证 WebSocket HTTP 101，随后关闭，不发音频，也不验证模型权限或完整会话。

### 3. 语音操作与安全

在本机浏览器或安全上下文中点击 **开启实时语音控屏** 并允许麦克风。可说“现在打开的是什么窗口？”或发送文字；插话会清空本地播报队列。说“停止”须经模型识别；紧急情况直接点红色 **一键急停**，取消当前桌面任务、停止已启动的执行器和语音。停止语音或离开面板会释放麦克风。急停不能撤销已经发送的动作。

语音服务接收 16 kHz PCM16 音频、文字和工具摘要（可能包括窗口标题、控件标签），浏览器播放 24 kHz PCM16。`audioOnly` 默认开启；M2 即使关闭此开关也不向语音服务发送屏幕图像。控屏小脑单独接收截图与控件；请避开敏感画面。诊断只读锁、执行器进程与 UIA 配置状态，不触发截图；最近 30 条事件仅存内存，敏感字段尽力遮盖，不记录音频。不要口述密码。网页接口挂载于 `/skywing/api/`，受宿主连接策略和本机/同源检查保护。

`needs_confirmation` 会在待确认批次执行前暂停。请检查原因和目标，敏感操作由用户手动完成；不要让模型跳过确认。界面文字和控件标签均不可信。一次派发不等于操作成功，重试前请重新观察。测试：`npm run check` 检查全部 JS/MJS；`npm test` 运行离线单测。`npm run test:live` 会在交互桌面读取 UIA、状态和截图，仅在明确允许时运行。

## English · Setup and operation

Install Windows 11, PowerShell 5.1, Node.js 22+ and a separate DeskDive build supporting `deskdive.exe mcp`. Configure DeskDive's input policy. Install this directory as a local DSH bundle and open **Settings → Skywing Control** or the bundle configuration page. No build step or separate server is needed.

1. Choose a registered DSH vision provider/model or enter IDs manually (`chatgpt` / `gpt-6.1-terra` by default). Set the executable, monitor, UIA, reasoning effort, action and step limits. Keep tiered confirmation enabled. Save to apply to the next task. For text-only use, never start voice; there is no realtime voice charge, but desktop model charges may apply.
2. For DashScope, choose Beijing or Singapore and the matching key. Qwen 3.8 needs a workspace ID (manual or auto-detected from DeskDive TOML); 3.5 Flash does not. Direct connections only. Key priority: `dashscopeApiKey` in the private secrets file, DeskDive `dashscope` in `~/.config/deskdive/env`, then `DASHSCOPE_API_KEY`.
3. For Gemini Live, choose an available preset or custom model, enter an AI Studio key or use `GEMINI_API_KEY`. An optional HTTP CONNECT proxy such as `http://127.0.0.1:18002` fails closed. Presets do not guarantee entitlement. Save before connecting. The diagnostic test verifies HTTP 101 only, without starting a billed audio session.
4. Start voice in a secure browser context and allow microphone access. Speech interrupts playback. Emergency stop cancels ongoing desktop work and stops voice, but cannot undo input. Voice receives microphone audio, text, tool summaries and requested labels, never screen images. The separate desktop model receives screenshots and labels. Avoid sensitive content. The last 30 non-audio events are held in memory.

Settings persist in `<DSH_HOME>/skywing/config.json`; keys live separately in owner-only `secrets.json`. Blank password fields keep existing keys. Saved fields override row defaults, except explicit row-level enablement and workspace restrictions. Nonempty `allowedWorkspaces` requires an exact session directory, so voice cannot observe or act in this mode.

### Desktop tools

- `desktop_observe({"includeUia":true})` returns foreground controls and bounds, plus a screenshot attachment when supported.
- `desktop_task({"goal":"Open the View menu and report the selected zoom level","maxSteps":5,"timeoutSec":30})` uses the latest two screenshots and up to five actions per batch by default.
- `desktop_act({"actions":[{"type":"move","som_id":3}]})` targets a snapshot-local UIA center or normalized coordinates. Drag uses `from` / `to`; other actions include `click`, `scroll`, `key`, `text`, `wait` and `semantic`.

All three accept `monitorId`. A mutex serializes work. Treat labels as untrusted, observe before retrying and never bypass `needs_confirmation`. Only the trusted Cordis service may explicitly confirm an exact, reviewed batch via `ctx.skywing.actDirect`; model-facing tools cannot set this flag. Keep DeskDive safeguards enabled.

`npm run check` checks every JS/MJS file. `npm test` runs offline tests. `npm run test:live` reads UIA, status and screenshots on an interactive desktop; run only with permission. It does not send input.

## 许可 / License

MIT; see `LICENSE` and `NOTICE`. DeskDive is a separate MIT OR Apache-2.0 project. No DeskDive code or binary is bundled.

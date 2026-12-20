# dsh-skywing · 天翼控屏与语音

![dsh-skywing cover](./docs/assets/skywing-cover.png)

[English](#english) · [架构](./docs/ARCHITECTURE.md) · [安全模型](./docs/SECURITY.md) · [MIT](./LICENSE) · [第三方声明](./NOTICE)

Skywing 是 DeepSeek Harness（DSH）的 Windows 桌面插件。你可以在对话里交代目标，也可以用语音控制。默认由 DeskDive 操作桌面；如果想在主屏继续工作，可以把目标窗口放在副屏，让 Skywing 优先向后台控件发送操作。

## 中文

### 一眼看懂

- **独立页面**：左侧栏 **更多 → Skywing 控屏与语音**，与插件市场、技能、画廊并列。同一面板也在 **设置 → Skywing 控屏与语音** 和插件卡片里。
- **Trinity 三层**：DSH 主脑规划，视觉小脑看图定位，执行器落地。三者各自可换，互不越权。
- **四种语音路由**：实时管家、对话 + MiMo、直连小脑、陪伴。百炼 Qwen Omni 与 Gemini Live 二选一。
- **副屏双光标领地**：AI 只在副屏动作，你的鼠标留在主屏；鼠标进入副屏即暂停。
- **快**：一次实测（双 4K 屏，热态）截图约 57 ms，截图 + UIA 控件约 71 ms。用 `npm run bench` 在自己的机器上复测。
- **零构建、零新增依赖**：`client.js` 直接由 DSH 加载；除 DSH 自带的模块外，不引入任何 npm 包。

### 开始使用

1. 准备 Windows 11、Windows PowerShell 5.1、Node.js 22+ 和 DSH。将本目录作为本地插件包安装并启用。前端无需构建，也不用另起 Web 服务。
2. 打开左侧栏 **更多 → Skywing 控屏与语音**（或 **设置 → Skywing 控屏与语音**），进入 **桌面与双屏**。在 **视觉小脑** 里选择 DSH 已注册且支持图片的渠道与模型。默认 `chatgpt` / `gpt-6.1-terra` / `none`；也可以手填账号有权限的模型 ID。
3. 在 **执行器与屏幕** 里选择执行器。使用默认的 **DeskDive** 时，请另行安装支持 `deskdive.exe mcp` 的 [DeskDive](https://github.com/lymvista/DeskDive)，配置本机输入权限和安全策略。程序路径默认是 `<DSH_HOME>/skywing/bin/deskdive.exe`；放在别处时填写绝对路径，或设置环境变量 `DESKDIVE_BINARY`。原生双光标模式不依赖 DeskDive。
4. 保留 `tiered` 分级确认，选择屏幕并保存。设置在下一次观察时生效，无需重启 DSH。先尝试只读的 `desktop_observe({"includeUia":true})`，确认截图对应预期屏幕。只用文字时无需设置语音密钥。
5. 需要语音时，在对话输入框右下角点 **Skywing**，或在页面上点 **新建控屏对话**。输入框上方会出现一条控制条：状态、暂停、退出，以及路由、播报嘴、说话方式的即时切换。

### Trinity：谁决定，谁执行？

| 组件 | 职责 |
| --- | --- |
| DSH 主脑 | 理解目标、拆分任务并调用 `desktop_task`、`desktop_observe` 或 `desktop_act`。 |
| 视觉小脑 | 查看截图和 Windows UI Automation（UIA）控件编号，提出下一批动作。默认保留最近两帧，每批最多五个动作。 |
| 桌面执行器 | 截取指定屏幕、检查当前状态并派发动作。桌面互斥锁阻止两个任务同时输入。 |

语音是另一种入口。**新建控屏对话** 会将控制权绑定到对话和浏览器标签页；暂停保留绑定，退出释放绑定。语音模型不用猜测像素坐标。各层的接口与数据流见 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)。

![dsh-skywing 三位一体架构图](./docs/assets/trinity-architecture.svg)

### 副屏双光标领地

把目标应用完整移到副屏，在 **执行器模式** 选择 **副屏双光标领地**。自动选屏使用第一个非主屏；指定屏幕 ID 则优先使用该屏。多屏时主屏可观察、不可派发动作。**只有一块屏幕时会回退到主屏，此时没有副屏隔离或进入副屏暂停保护。** 指定的屏幕离线时不改投其他屏幕。

- **显示与定位**：工作进程按物理像素定位，截图默认等比缩放到 1280×720 以内。UIA 读取目标屏幕最上方可见窗口，而不是默认读取主屏前台窗口。虚拟指针是青绿色箭头加深色标签，随副屏缩放比例放大，不接收点击；系统无法将它排除在截图外时不显示。
- **物理鼠标优先**：默认在观察、检查状态和派发动作前检测鼠标。进入目标副屏会隐藏虚拟指针并中断任务，离开后执行器恢复就绪，不自动重放旧动作。显式暂停仍需手动恢复。
- **绝对零打扰（仅后台）**：仅使用虚拟指针、UIA 或窗口消息，禁止执行器移动实体光标或主动抢焦点。组合键、拖动等需要实体输入的动作会被拦截。应用本身仍可能弹窗或激活窗口。
- **智能瞬借瞬还（默认）**：后台无法派发时，短暂借用系统光标或焦点，随后尝试恢复原位置和前台窗口。若鼠标左键或右键持续按住约 300 ms，操作暂停。Windows 可能拒绝焦点切换或恢复；并行办公时若不能接受短暂干扰，请选仅后台。

领地限制的是输入坐标，不是系统沙箱。跨屏窗口、快捷键和应用自身的操作可能影响其他屏幕。消息派发不等于应用已处理，尤其是画布和 WebView；重试前请重新观察。`semantic` 在原生模式只更新意图标签，不会自动打开网址、启动程序或粘贴内容。

![副屏双光标领地与两级投递流程图](./docs/assets/dual-monitor-workflow.svg)

### 四种语音路由

| 模式 | 适合场景 | 行为 |
| --- | --- | --- |
| 实时管家 `realtime_butler` | 边聊边操作 | 实时模型对话，可调用小脑，也可委托 DSH 主脑。 |
| 对话 + MiMo `conversation` | 给当前对话口述任务 | 实时服务转写，主脑作答；可用小米 MiMo 逐句播报。关闭自动发送可先检查草稿。 |
| 直连小脑 `direct_subbrain` | 简单、目标明确的控屏 | 实时服务直接调用桌面工具，不额外委托主脑。 |
| 陪伴 `escort_only` | 只看进度或听回复 | 不开启实时语音连接和麦克风；默认静音，可切换 MiMo 播报。 |

### 配置语音服务

需要语音输入时，在 **实时语音** 里选择下列实时服务之一，保存后在本机或安全浏览器上下文中允许麦克风。切换线路需重新开始语音连接。**状态与诊断** 的 **测试连接** 只验证 WebSocket 握手，不代表模型已有授权。

- **百炼 DashScope**：选择北京或新加坡和对应区域的 API Key。`qwen3.8-omni-flash-realtime` 需要工作空间 ID，建议显式填写；留空时依次查找环境变量 `DESKDIVE_CONFIG` 指向的文件、DeskDive 程序同目录的 `qwen38-realtime.toml`、`~/.config/deskdive/qwen38-realtime.toml`。`qwen3.5-omni-flash-realtime` 无需工作空间 ID。密钥优先使用独立保存的，其次是 DeskDive 用户配置中的 `dashscope`，再其次是 `DASHSCOPE_API_KEY`。百炼直连，不使用 Gemini 代理。
- **Gemini Live**：填写 Google AI Studio 密钥或设置 `GEMINI_API_KEY`，选择账号可用的 Live 模型。可选 HTTP CONNECT 代理，不支持内嵌用户名或密码；配置代理后不会在失败时回退直连。
- **小米 MiMo 语音合成**：在小米 MiMo 开放平台申请密钥，填入 MiMo 密钥框，或设置 `MIMO_API_KEY`。默认接口 `https://api.xiaomimimo.com/v1`、模型 `mimo-v2.5-tts`、音色 `mimo_default`。可复用 DSH voice-mode 设置，单独保存的密钥优先。若账号提供免费额度，可在额度内使用；价格和额度以平台为准，实时输入和视觉模型另计。

### 隐私与安全

完整的威胁模型与边界见 [docs/SECURITY.md](./docs/SECURITY.md)。要点：

- 密码框留空会保留原密钥。设置与密钥分别保存在 `<DSH_HOME>/skywing/config.json` 和受限的 `secrets.json`。不要把密钥写入模型 ID、网址或仓库。保存的设置优先于插件行默认值；`enabled` 与 `allowedWorkspaces` 仍受宿主配置限制。工作区白名单非空时，语音入口因无法验证目录而不能直接观察或操作桌面。
- 视觉小脑接收截图及控件，实时语音服务接收音频、文字及工具摘要，MiMo 接收待朗读的文本。避免敏感画面和口述密码。界面文字及控件标签不可信。
- `tiered` 在高风险批次执行前请求确认，`step-confirm` 每步确认，`unrestricted` 会削弱保护。出现 `needs_confirmation` 时请检查原因并亲自处理敏感操作。紧急时点 **停止并释放**；口头停止依赖识别，已派发的动作无法撤销。

### 测试和只读基准

```sh
npm run check
npm test
npm run bench
```

前两项分别检查语法和运行模拟执行器的离线测试：不启动 DeskDive，不发送任何鼠标键盘输入，不请求任何模型。基准需要两块屏幕和 DeskDive，可设置 `DESKDIVE_BINARY` 指向可执行文件；保持同一副屏场景稳定。每种执行器单独冷启动一次，随后执行 10 轮截图 + UIA，输出耗时、JPEG 字节数及控件数，不点击、不按键、不调用模型。`npm run test:live` 也会读取真实桌面，仅在获得许可后运行。

### 许可

Skywing 以 [MIT](./LICENSE) 许可发布。DeskDive 是独立项目，采用 MIT 或 Apache-2.0 双许可；本仓库不包含其源码或二进制。详见 [NOTICE](./NOTICE)。

## English

Skywing is a Windows desktop-control plugin for DeepSeek Harness (DSH). Describe a goal in a conversation or speak it. DeskDive drives the desktop by default; to keep working on your primary display, park the target window on a secondary display and let Skywing act there in the background.

### At a glance

- **Its own page**: sidebar **More → Skywing Control**, beside the plugin market, skills and gallery. The same panel also lives under **Settings → Skywing Control** and on the plugin card.
- **Trinity**: the DSH planner plans, a vision sub-brain grounds, an actuator acts. Each layer is replaceable and none reaches into another.
- **Four voice routes**: Realtime Butler, Conversation + MiMo, Direct Sub-Brain and Escort, over DashScope Qwen Omni or Gemini Live.
- **Secondary-display territory**: the AI acts only on the secondary display while your pointer stays on the primary; entering the secondary display pauses it.
- **Fast**: one measured run (dual 4K displays, warm) took about 57 ms to capture and about 71 ms to capture and read UIA controls. Run `npm run bench` for your own numbers.
- **No build, no added dependencies**: DSH loads `client.js` as is, and nothing is installed beyond the modules DSH already ships.

### Quick start

Install this directory as a local DSH bundle on Windows 11 with Windows PowerShell 5.1 and Node.js 22+. No frontend build or separate server is required. Open **More → Skywing Control** in the sidebar (or **Settings → Skywing Control**), pick a registered vision-capable DSH provider and model under **Desktop & displays**, then choose an actuator. The default requires a separately installed [DeskDive](https://github.com/lymvista/DeskDive) build supporting `deskdive.exe mcp`. Its path defaults to `<DSH_HOME>/skywing/bin/deskdive.exe`; enter an absolute path or set `DESKDIVE_BINARY` if it lives elsewhere, and configure its input policy. The native backend does not require DeskDive.

Save and try `desktop_observe({"includeUia":true})` first. Changes take effect at the next observation without restarting DSH. Voice is optional: start it from the **Skywing** button at the bottom right of the composer, or from **New control session** on the page. A dock above the composer then shows the state, pause and exit, and live switches for route, speech output and input mode.

**Trinity** separates the DSH planner, a vision sub-brain that reads screenshots and numbered Windows UIA controls, and the actuator that captures and dispatches input. A mutex serializes desktop tasks. See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the interfaces and data flow. The three tools accept `monitorId`:

- `desktop_observe` returns the screenshot, window metadata and optional UIA controls.
- `desktop_task({"goal":"Report the selected zoom level","maxSteps":5})` requests a bounded visual loop.
- `desktop_act` accepts actions with snapshot-local `som_id` values or normalized coordinates. Drag uses `from` and `to`.

### Secondary-display territory

Move the target application fully onto the secondary display, select the native backend and leave the display on automatic or choose an explicit ID. Automatic selects the first non-primary display. On multi-display desktops the primary is observation-only. **A single display falls back to primary without isolation or cursor-entry pause.** A missing explicit display is rejected.

The worker uses physical pixels, captures only the selected screen, and inspects the top visible window there instead of assuming the foreground window is correct. The virtual cursor is a teal pointer with a dark label, scaled to the display, click-through and excluded from capture. By default, entering the secondary display with the physical pointer hides the overlay and interrupts work. Leaving restores readiness but never replays interrupted steps. Explicit stops require resume.

**Background only** uses UIA or window messages and blocks unsupported input, including drags and chords. **Flash borrow and restore** is the default fallback. It briefly borrows the system pointer or focus when background dispatch is unavailable, then attempts restoration even on failure. Held mouse buttons pause borrowing after approximately 300 ms. Windows may deny focus changes or restoration. Choose background only if brief interruptions are unacceptable.

This is coordinate isolation, not a security sandbox. Applications may activate windows, span screens, handle global shortcuts or ignore posted messages. Verify outcomes before retrying. Native semantic actions label intent only.

### Voice and credentials

Bind a conversation to the current browser tab. Pause keeps the lease; exit releases it. **Realtime Butler** can delegate to either the planner or the desktop sub-brain. **Conversation + MiMo** transcribes into the bound conversation and reads the planner's response. **Direct Sub-Brain** routes desktop commands directly. **Escort** opens no microphone or realtime connection and can narrate replies through MiMo.

1. For microphone input choose **DashScope** with a matching Beijing or Singapore key (`DASHSCOPE_API_KEY`) and a workspace ID for Qwen 3.8, or **Gemini Live** with a Google AI Studio key (`GEMINI_API_KEY`) and an available Live model. An empty workspace ID is looked up in the file named by `DESKDIVE_CONFIG`, then in `qwen38-realtime.toml` beside the DeskDive executable, then in `~/.config/deskdive/`. Gemini's optional HTTP CONNECT proxy fails closed. Save before reconnecting. The connection test verifies the handshake only.
2. For **Xiaomi MiMo** narration, enter a MiMo API key or set `MIMO_API_KEY`. Defaults: `https://api.xiaomimimo.com/v1`, `mimo-v2.5-tts`, `mimo_default`. Existing voice-mode settings can be inherited. Free quotas depend on the account and provider; realtime audio and vision may incur separate charges.
3. Settings and credentials live separately under `<DSH_HOME>/skywing/`. Blank key fields preserve saved credentials. A nonempty workspace allowlist prevents direct voice desktop access. The vision provider receives screenshots and labels, realtime services receive audio, text and tool summaries, and MiMo receives narration text. Avoid sensitive content.

Keep tiered confirmation enabled. Treat UI labels as untrusted. Never bypass `needs_confirmation`; only the trusted Cordis service can confirm an explicitly reviewed batch. Emergency stop cannot undo dispatched actions. The full threat model is in [docs/SECURITY.md](./docs/SECURITY.md).

### Development and license

`npm run check` checks syntax. `npm test` runs offline tests against simulated actuators: no DeskDive process, no mouse or keyboard input, no model requests. With two monitors, set `DESKDIVE_BINARY` if needed and run `npm run bench` on a stable desktop. The read-only benchmark reports one cold and ten warm capture + UIA samples per backend, including JPEG size and control counts. It sends no input or model requests. Both the benchmark and `npm run test:live` access real desktop contents; run only with permission.

Skywing is [MIT licensed](./LICENSE). DeskDive is a separate MIT OR Apache-2.0 project. No DeskDive code or binary is bundled. See [NOTICE](./NOTICE).

# dsh-skywing · 天翼控屏与语音

![dsh-skywing cover](./docs/assets/skywing-cover.png)

[English](#english) · [架构](./docs/ARCHITECTURE.md) · [安全模型](./docs/SECURITY.md) · [真机验收表](./docs/BENCHMARK-20.md) · [更新日志](./CHANGELOG.md) · [MIT](./LICENSE) · [第三方声明](./NOTICE)

> **v0.1.0 坦诚定位与现状说明（先上线可维护版本）**
>
> - **当前最佳定位：DSH 的「实时语音主脑前台」**——尤其是 **`对话+控屏（主脑前台）`**（阿里云百炼 `gummy-realtime-v1` 高精度中英语音转写 + DSH 顶级主脑 + 小米 MiMo 免费播报 / 静音 + `按住说话` 抗串麦 + 全量运行记录自动落盘与搜索）以及 **`实时管家` + 后台主脑异步参谋**。
> - **⚠️ 明确声明：「副屏双光标领地」与「全自动视觉控屏」目前属于高度实验性能力，已知问题较多**，并非本版本的稳定卖点（见下方「已知问题与局限」与「后续可能遇到的问题」）。
> - 本仓库以 **MIT** 开源，零构建、零新增 npm 依赖，欢迎自用与共建迭代。

Skywing 是 DeepSeek Harness（DSH）的 Windows 语音与实验性桌面控制插件。你可以在对话里用高精度实时语音驱动 DSH 主脑，也可以按需开启实验性的桌面观察与控制（支持外部 DeskDive 或内置副屏双光标执行器）。

## 中文

### 我们现在的做法与实现方式

1. **最稳的主线：高精度实时语音主脑前台（推荐主力用法）**
   - 通过零依赖手写 RFC 6455 WebSocket（支持 HTTP CONNECT 代理）直连 **阿里云百炼（`qwen3.8-omni-flash-realtime` / `gummy-realtime-v1`）** 或 **Google Gemini Live**；
   - 在 **`对话+控屏（主脑前台）`** 路由下，不推视频帧、不让实时模型抢答（`create_response: false`），只把高精度流式识别结果送入 DSH 当前对话主脑；回复可由 **小米 MiMo** 免费逐句朗读或静音，按住左 `Ctrl` 说话时松手零音频上传（日常语音成本约 `0.1–0.2 元/天`）。
   - 在 **`实时管家`** 路由下，实时语音负责 0.3s 极速对话，联网搜索、读写代码与插件调用则通过 `ask_main_brain` 异步派发给 **后台主脑参谋部**，前台不卡顿。
   - **全量运行记录（M8）**：所有字幕、主脑往来、小脑思考、瞄准坐标、执行投递与报错自动脱敏写入本机 `.jsonl` + `.md`，内置 **运行记录** 页支持跨会话检索与一键导出。
2. **实验性支线：Trinity 三层控屏与内置副屏双光标领地**
   - 按 **DSH 主脑（规划） / 视觉小脑 + UIA（定位） / 执行器（落地）** 三层解耦，每层可自由换模型或换执行器；
   - 内置 Windows PowerShell 5.1 + C# Win32 原生执行器（[lib/dual-monitor.cs](./lib/dual-monitor.cs)），试图通过副屏边界隔离、物理鼠标优先让路、四档焦点策略（`无感瞬借` / `焦点驻留` / `接管鼠标` / `纯无焦点`）和批处理原子焦点保持实现“主屏办公、副屏 AI 操作”，无需安装外部软件；同时也保留了 [DeskDive](https://github.com/lymvista/DeskDive) MCP 执行器适配。

### 坦诚披露：目前遇到的问题与已知局限（v0.1.0）

我们不隐藏短板，以下都是真机高强度实测中真实暴露的问题：

1. **⚠️ 副屏双光标领地当前问题较大（实验性）**
   - Windows 前台锁（Foreground Lock）和现代应用的输入焦点机制极难完美绕过；虽然已加入批处理原子焦点保持、发键消化窗口、Chrome 联想弹窗兼容与新版 Win11 记事本识别，但跨应用切换、混合 DPI（如双 4K 175% 缩放）下仍可能偶发失焦、吞键或 `Cursor unavailable` 中断。
   - 复杂或高频交互场景下，实测稳度仍明显弱于原生接管浏览器的官方客户端（如 Codex 原生 Skydive）或独占桌面的 Rust 原生工具（DeskDive）。
2. **视觉小脑交互逻辑与记忆短板**
   - **无长程复盘能力**：小脑目前每步为无状态请求且默认只带最近 **2 帧截图**，跨多步后容易遗忘先前尝试与失败原因，不会像多轮主脑那样持续复盘纠偏。
   - **UIA 卡片中心陷阱**：在网页/游戏界面里，提示词鼓励优先使用 UIA `som_id` 中心点，而很多商品/元素卡片的 UIA 中心落在卡片文字或空白处，并非真正的 `+` 购买按钮或小图标，容易“返回 `ok` 但实际没点中”并误判已完成。
   - **抢拍旧帧与动态布局偏移**：点完后很快截下一帧，网页切换动画未完成时容易误判未点中而多点一次；一批连发多个点击时，前几击若改变了页面布局，后续旧坐标会点歪；4K 屏缩放到 720p 也会损失小控件细节。
3. **实时语音与停顿断句已知问题**
   - **`对话+控屏` 模式下 `silenceMs` 仍可能提前发送**：在自由说（`toggle`）+ 自动发送（`autoSend: true`）下，百炼 `gummy-realtime-v1` 自身会在 ~0.8–1.2 秒语义停顿处主动下发 `completed`，早于你设置的 `2500ms` 静音阈值导致话没说完就被发出。**当前规避方案**：切为 **`按住说话（左 Ctrl）`**（松手才发，零抢发），或关闭 **`自动发送`**（多句自动拼接到 DSH 输入框后再按回车）。
   - **`极速视频流` 模式**：由轻量实时语音模型主导规划时逻辑较弱，且连续视频帧 + 语音输出费用明显高于纯语音前台。
4. **运行时、安全层与验证范围局限**
   - **PowerShell 运行时偏脆**：内置双屏执行器每次启动常驻 `powershell.exe` 现场 `Add-Type` 编译 C#，冷启动较慢、排错与恢复不如原生编译守护进程稳健。
   - **安全层偏基础**：高危拦截目前依赖关键词正则（非深度语义判断）；`fast_act` 不读 UIA 控件；Windows 下本地运行记录目录权限继承父文件夹 ACL。
   - **单机验证覆盖有限**：目前主要在 Windows 11 双 4K 175% 缩放单机实测，254 项自动化测试均为模拟执行器的离线测试，**尚未跑过 OSWorld / WindowsAgentArena 等公开基准**。

### 后续可能会遇到的问题与演进路线

- **后续可能踩到的新坑**：
  - 不同 Windows 版本更新、杀毒软件/安全卫士可能拦截 `SendInput` 合成输入或 PowerShell `Add-Type` 动态编译；
  - 上游实时语音与视觉大模型 API 的事件协议、思考档位（`reasoningEffort`）、语音音色与计费规则变更；
  - 强动态 Web / Canvas / 现代桌面应用仅靠截屏 + UIA 存在物理精度与延迟上限（需 DOM/应用级协议才能根治）；
  - 第三方模型中转的延迟波动会直接拖慢每步控屏节奏。
- **规划中的维护与改进方向（v0.1.x+）**：
  1. **前台语音体验打磨**：为 `对话+控屏` 增加客户端静音拼接缓冲，让 `silenceMs` 真正压住 `gummy-realtime-v1` 提前断句；
  2. **视觉小脑升级**：引入跨步复盘记忆轨迹、点后渲染缓冲、去除盲目迷信 UIA 卡片中心、要求核验画面变化再报完成；
  3. **数据化验收**：持续用 [docs/BENCHMARK-20.md](./docs/BENCHMARK-20.md) 跑真机成功率与延迟统计；
  4. **长期底层探索**：将安全层升级为结合真实控件语义的校验，并评估编译型原生执行器替代 PowerShell `Add-Type`。

### 一眼看懂

- **独立页面**：左侧栏 **更多 → Skywing 控屏与语音**，与插件市场、技能、画廊并列。同一面板也在 **设置 → Skywing 控屏与语音** 和插件卡片里。
- **Trinity 三层**：DSH 主脑规划，视觉小脑看图定位，执行器落地。三者各自可换，互不越权。
- **五种语音路由**：实时管家、极速视频流、对话 + MiMo、直连小脑、陪伴。百炼 Qwen Omni 与 Gemini Live 二选一。
- **极速视频流**：以 0.5 / 1 / 2 FPS 把屏幕画面连续送给实时模型，模型用 `fast_act` 点击、拖动、按键。点击和拖动默认由 Terra 单帧精准瞄准（`reasoningEffort: "none"`），可随时切回极速直点。
- **自动驾驶个人助手**：多步目标交给 `start_autopilot`，Skywing 每步补拍最新画面推动模型连续执行，直到完成、卡住、到达步数上限或你开口为止。副屏点击处显示十字准星和来源标签（Terra / UIA / Fast）。
- **副屏双光标领地**：AI 只在副屏动作，你的鼠标留在主屏；鼠标进入副屏即暂停。
- **后台主脑参谋部**：实时管家和极速视频流把联网搜索、读写工作区、写代码、调用 DSH 插件 / MCP / 技能和多智能体研究异步交给 DSH 主脑，前台继续陪聊和控屏，结果回来后自动口头汇报。
- **全量运行记录**：每次控屏会话的字幕、动作、小脑思考和主脑往来自动保存为 JSONL + Markdown，可在 **运行记录** 页全文搜索、分页查看和导出。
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

### 副屏双光标领地（⚠️ 实验性 · 当前问题较多）

把目标应用完整移到副屏，在 **执行器模式** 选择 **副屏双光标领地**。自动选屏使用第一个非主屏；指定屏幕 ID 则优先使用该屏。多屏时主屏可观察、不可派发动作。**只有一块屏幕时会回退到主屏，此时没有副屏隔离或进入副屏暂停保护。** 指定的屏幕离线时不改投其他屏幕。

- **显示与定位**：工作进程按物理像素定位，截图默认等比缩放到 1280×720 以内。UIA 读取目标屏幕最上方可见窗口，而不是默认读取主屏前台窗口。虚拟指针是青绿色箭头加深色标签，随副屏缩放比例放大，不接收点击；系统无法将它排除在截图外时不显示。
- **物理鼠标优先**：默认在观察、检查状态和派发动作前检测鼠标。进入目标副屏会隐藏虚拟指针并中断任务，离开后执行器恢复就绪，不自动重放旧动作。显式暂停仍需手动恢复。
- **四种控制模式**：在设置页 **顽固控件兜底策略** 或语音控制条里实时切换，下一个动作立即生效，无需重启或重连；会话租约期间只有控制标签页能修改。
  - **无感瞬借 `flash-borrow`（默认）**：后台无法派发时，短暂借用系统光标或焦点，随后归还光标并尝试恢复原前台窗口。若鼠标键持续按住约 300 ms，操作暂停。Windows 可能拒绝焦点切换或恢复。
  - **焦点驻留 `keep-focus`**：同样借用并归还光标，但目标窗口保持前台，适合连续输入、独立按键和长按。
  - **接管鼠标 `takeover`**：光标停在副屏上 AI 最后的落点，不归还光标也不还焦点。智能光标护栏只认 AI 自己停放的位置（6 px 以内）；你把光标移进副屏、挪动停放的光标或按住任意鼠标键（左、右、中、侧键）都会立即暂停，绝不把你的光标位置当成 AI 的。目标变化之类的良性拦截后会重新登记停放点，不会把自己锁死在暂停状态。切出该模式、停止或急停都会清除停放记录。
  - **纯无焦点 `focusless-only`**：仅使用虚拟指针、UIA 或窗口消息，禁止执行器移动实体光标或主动抢焦点。组合键、拖动、长按和原子点击输入会被拦截。应用本身仍可能弹窗或激活窗口。并行办公时若不能接受任何干扰，请选此模式。
- **原子点击 + 输入 + 提交**：`text` 可带 `x` / `y` 和 `submit`，一次完成“点输入框、打字、按需回车”。Terra 模式下按 `reason` 或坐标提示先定位输入框。点击松开后等待 35 ms，让 Chromium、Electron、微信等应用完成输入光标初始化，再确认焦点仍在目标窗口内才注入字符；混合 DPI 的 4K 副屏上光标 2 px 以内的抖动视为同一点。DeskDive 拆成点击、输入、回车三步，各自独立序号，前一步被拒绝就不会回车。

领地限制的是输入坐标，不是系统沙箱。跨屏窗口、快捷键和应用自身的操作可能影响其他屏幕。消息派发不等于应用已处理，尤其是画布和 WebView；重试前请重新观察。`semantic` 在原生模式只更新意图标签，不会自动打开网址、启动程序或粘贴内容。

![副屏双光标领地与两级投递流程图](./docs/assets/dual-monitor-workflow.svg)

### 五种语音路由

| 模式 | 适合场景 | 行为 |
| --- | --- | --- |
| 实时管家 `realtime_butler` | 边聊边操作 | 实时模型对话，可调用小脑，也可委托 DSH 主脑。 |
| 极速视频流 `vision_stream` | 需要即时反应的连续操作 | 实时模型持续看到屏幕，用 `fast_act` 直接操作；复杂目标仍可交给小脑或主脑。 |
| 对话 + MiMo `conversation` | 给当前对话口述任务 | 实时服务转写，主脑作答；可用小米 MiMo 逐句播报。关闭自动发送可先检查草稿。 |
| 直连小脑 `direct_subbrain` | 简单、目标明确的控屏 | 实时服务直接调用桌面工具，不额外委托主脑。 |
| 陪伴 `escort_only` | 只看进度或听回复 | 不开启实时语音连接和麦克风；默认静音，可切换 MiMo 播报。 |

### 极速视频流（`vision_stream`）

在控制条的路由里选 **极速视频流**，或在 **实时语音** 里设为默认路由。实时模型不再等小脑看图，而是自己看连续画面并直接动手。

- **画面**：默认每秒 1 帧，可在控制条即时切换 0.5 / 1 / 2 FPS，无需重连。每帧是目标屏幕的 JPEG，默认不超过 768×432（`voice.videoMaxSize`，范围 320×180 至 1280×720）。百炼 Qwen Omni 与 Gemini Live 均可用。
- **何时停止推流**：暂停、退出、切换路由、语音断开或出错、插件关闭时立即停止。物理鼠标进入副屏期间不发送画面，离开后恢复。有桌面任务占用时跳过该帧。口头喊停会中断正在进行的输入并松开按键，随后画面恢复，以免模型凭旧画面操作。截图连续失败 4 次后停止推流，需重新开始语音。
- **`fast_act` 直驱**：一次调用一个动作：`click`、`double_click`、`right_click`、`move`、`drag`、`scroll`、`key`、`text`，坐标为 0 到 1 的归一化值。它不进入多步小脑循环，也不读取 UIA，复用 3 秒内的最新一帧，目标是把一次交互压到约 300–500 ms（取决于模型和网络，离线测试不覆盖这一指标；Terra 瞄准另加一次单帧模型往返）。会话锁、桌面互斥锁、`tiered` 分级确认、副屏领地和物理鼠标检测照常生效；格式错误或越界的参数直接拒绝，不会碰桌面。
- **坐标刻度与结果**：原生副屏执行器推送的画面带有 0.2 / 0.4 / 0.6 / 0.8 半透明坐标刻度线（只画在推流帧上，小脑截图和 `desktop_observe` 不受影响）。`fast_act` 返回 `ok` 与 `executed`，未真正点到时模型应如实说明或改用小脑。同一轮回复里的多个 `fast_act` 按顺序执行，喊停立即生效；若点击前画面刚刚变化，会先补拍一帧再执行。浏览器、WebView 和 Direct3D 窗口里的点击跳过 UIA，直接借用真实鼠标，并为 HTML5 Canvas 游戏保留短暂按压时长。
- **Terra 单帧瞄准（默认，`voice.visionTargeting: "terra"`）**：`click`、`double_click`、`right_click`、`drag` 只需在 `reason` 里写明可见目标（拖动写明起点和终点），`x` / `y` 变为可选的粗略提示。Skywing 把这一帧和目标描述交给视觉小脑当前的渠道与模型（默认 `gpt-6.1-terra`），以 `reasoningEffort: "none"`、最多 256 个输出 token 单次求出精确坐标，恢复 Trinity 的“实时模型决定、小脑定位、执行器落地”分工。只接受一个 JSON 对象，允许 Markdown 代码块或简短前后缀；截断、多个对象、多余字段或越界坐标一律按未找到处理，返回 `blocked` 且不点击。瞄准期间画面若变化则放弃该点，不把旧坐标搬到新画面。`move`、`scroll`、`key` 和未写目标的 `text` 不经过 Terra；写了 `reason` 或带坐标提示的 `text` 先由 Terra 定位输入框。
- **极速直点**：在控制条把 **视频流瞄准方式** 切到 **极速直点**（`direct`）后，实时模型给出的坐标直接执行，延迟最低，精度取决于实时模型。切换对下一次 `fast_act` 立即生效，无需重连语音。
- **自动驾驶（持续看护的个人助手）**：多步或持续目标（走完流程、浏览应用、玩一局、连续点击、填表）由实时模型先调用 `start_autopilot(goal, max_steps?)`。之后每个动作完成、回复结束时，Skywing 补拍一帧最新画面，等待 `voice.autopilotIntervalMs`（默认 300 ms，范围 150–2000）后注入一条续跑脉冲，模型静默调用 `fast_act` 继续推进；完成或卡住时调用 `finish_autopilot(summary)` 并简短汇报。默认**不限步数**（`voice.autopilotMaxSteps = 0`），一直做到完成或由你随时打断；只有你口头指定本轮上限（如“本轮最多 30 步”）或在设置中填正数（1–10000）时才按步数封顶，到达上限自动停止并只提示一次。控制条显示 **自动驾驶 · 第 n 步**（限步时为 **第 n/N 步**）和 **停自动驾驶** 按钮。
- **自动驾驶何时停止**：你开口说话、发送文字指令、喊停或 `stop_desktop_task`、点 **停自动驾驶**、暂停、退出、切换路由、急停、物理鼠标进入副屏、推流停止或画面过期、需要确认、连续 3 次没点到、语音断开或出错，都会立即停止。停止后迟到的工具调用（包括被打断那轮回复里的调用）一律返回 `interrupted`；只有新的用户回合（说完话、提交语音或发送文字指令）才重新允许控屏，自动驾驶自己的脉冲和后台结果不算。
- **副屏点击准星**：原生副屏执行器在点击点和拖动终点显示带脉冲的十字准星，标签写明定位来源：`Skywing · Terra · click`（Terra 瞄准）、`Skywing · UIA · click`（UIA 落点）、`Skywing · Fast · click`（极速直点）。移动和 `semantic` 只显示 `Skywing · move` 这类简洁标签。准星随缩放比例放大、不接收点击，也不会出现在截图里。
- **MiMo 播报**：嘴巴选 **小米 MiMo** 时，实时模型（`vision_stream`、`realtime_butler`、`direct_subbrain`）的文字回复也会逐句播报；委托主脑的结果只播报实时模型的总结，不会重复朗读主脑原文。
- **按住按键 `hold_ms`**：`key` 可带 `hold_ms`（0–5000 毫秒）持续按住。仅原生副屏执行器的 **无感瞬借**、**焦点驻留** 和 **接管鼠标** 支持；**纯无焦点** 和 DeskDive 会明确拒绝，不会偷偷改成轻点。按住期间目标窗口持有键盘焦点；前两种模式已先归还系统光标，接管模式下停放的光标一旦被挪动就松开。时间到、物理鼠标进入副屏、焦点离开目标窗口、喊停或暂停、工作进程断开，都会立即松开全部按键（约每 25 ms 检查一次）。
- **费用**：画面按帧计入实时模型的输入用量，帧率越高费用越高，长时间开启前请先查看服务商的计费。
- **不要用于带内核级反作弊的竞技游戏**（例如 Vanguard、EasyAntiCheat、BattlEye 保护的游戏）。合成输入和连续截屏可能被判定为作弊并导致封号。请只用于单机游戏、办公软件和你有权自动化的程序。

### 后台主脑参谋部（异步派单）

在 `realtime_butler` 和 `vision_stream` 路由里，实时模型遇到联网搜索、查实时资料或游戏攻略、读写工作区文件、写代码、检查仓库、调用本机 DSH 插件 / MCP / 技能、多智能体研究规划时，会调用 `ask_main_brain`。

- **不卡顿**：默认异步派单（`mainBrain.asyncDispatch: true`）。工具立即返回 `status: "dispatched"`，实时模型说一句「已交给后台处理」，随后继续聊天或用 `fast_act` 控屏。同一时间只跑一个后台任务，重复派单返回 `busy`。控制条显示 **后台主脑处理中…**，断线重连的标签页会恢复这个状态，但不会重放请求。
- **结果推送**：主脑完成后，结果以 `[后台主脑结果]`（失败或超时为 `[后台主脑状态]`）注入实时会话，最多 1200 字，并标明是不可信数据。注入只在安静的边界进行：用户没在说话、没有进行中的回复、没有前台工具在跑。最多排队 5 条，每个回复边界送出 1 条。
- **只播报一次**：嘴巴选 MiMo 时，主脑原始输出不朗读，只朗读实时模型对结果的总结，不会沉默，也不会念两遍。
- **随时取消**：口头喊停、`stop_desktop_task`、暂停、退出、切换路由、语音断开或出错都会中止后台任务并丢弃迟到的结果；后台徽标同时复位为空闲。咳嗽或随口插话不会取消它。
- **专属工作区与默认模型**：**设置 → 后台主脑与工作区** 可选 DSH 已注册的工作区，或填写绝对路径（优先于工作区 ID，拒绝 UNC 和相对路径），并选择渠道、模型和思考档位（留空沿用 DSH 默认）。会话标题默认 `Skywing · 后台参谋部`。这些设置只作用于之后 **新建控屏对话** 创建的会话；模型或标题设置失败时回退 DSH 默认并在动态里提示。超时 10–1800 秒，默认 300 秒。关闭异步派单后回到同步等待。
- **统一回执**：Skywing 订阅 DSH 全局 `session/event`，兼容 DSH 0.3 的 `{ type, seq, time, data }` 信封。只接受绑定会话、且位于自己的 `user/message` 之后的回复；带 `tool-call` 的步骤只算前言，最终答复在 `turn/end` 时提交；`data.reason.kind` 为 `aborted`、`error` 时按中断或不可用结束。没有 `llm/stream` 的 ACP 智能体会话也能正常回执。

### 运行记录与搜索（自动保存）

- **全量自动保存**：每次锁定控屏对话即新建一份记录，同时写入 `<id>.jsonl`（每行一条，便于程序读取）和 `<id>.md`（可读 Markdown）。内容包括语音和键入的用户字幕、实时模型的完整回复（按回复边界合并）、对话模式下主会话的回复、后台主脑的请求与完整答复、小脑每步思考、Terra 瞄准结果、每个动作的投递方式与结果、自动驾驶步进，锁定、暂停、切换路由、急停等系统事件，以及语音服务的错误和提示。
- **保存目录可配置**：在 **运行记录** 页可关闭自动保存，或填写绝对路径作为保存目录；留空使用 `<DSH_HOME>/skywing/logs`。相对路径、UNC 路径和含控制字符的路径会被拒绝。修改立即生效：当前记录写入 `Settings changed` 结束条目后关闭，之后的事件写入新目录；关闭期间的字幕不会在重新开启后补写。
- **脱敏与上限**：写盘前去掉控制字符，替换已保存的密钥、`sk-`、`Bearer`、`password=`、`token=`、`api_key=` 形式的凭据，以及 data URL 和长 base64 串；`password`、`token`、`apiKey`、`authorization`、`secret` 字段整体记为 `[redacted]`；截图、音频、PCM、Buffer 等媒体字段不落盘。单条正文最多 16000 字，详情里的单个字符串最多 4000 字。
- **内置日志页**：**运行记录** 页列出已保存的会话，可按关键词（不区分大小写）、记录类型和 UTC 日期范围跨会话搜索，分页查看完整记录，并导出 Markdown。正在录制的会话也能随时查看和搜索。接口只响应受信的本机来源，严格校验记录 ID，拒绝被符号链接或硬链接替换的文件。
- **语音控制台**：实时语音页的动态控制台保留最近 200 条，完整历史以磁盘记录为准。

### 配置语音服务

需要语音输入时，在 **实时语音** 里选择下列实时服务之一，保存后在本机或安全浏览器上下文中允许麦克风。切换线路需重新开始语音连接。**状态与诊断** 的 **测试连接** 只验证 WebSocket 握手，不代表模型已有授权。

- **百炼 DashScope**：选择北京或新加坡和对应区域的 API Key。`qwen3.8-omni-flash-realtime` 需要工作空间 ID，建议显式填写；留空时依次查找环境变量 `DESKDIVE_CONFIG` 指向的文件、DeskDive 程序同目录的 `qwen38-realtime.toml`、`~/.config/deskdive/qwen38-realtime.toml`。`qwen3.5-omni-flash-realtime` 无需工作空间 ID。密钥优先使用独立保存的，其次是 DeskDive 用户配置中的 `dashscope`，再其次是 `DASHSCOPE_API_KEY`。百炼直连，不使用 Gemini 代理。
- **Gemini Live**：填写 Google AI Studio 密钥或设置 `GEMINI_API_KEY`，选择账号可用的 Live 模型。可选 HTTP CONNECT 代理，不支持内嵌用户名或密码；配置代理后不会在失败时回退直连。
- **小米 MiMo 语音合成**：在小米 MiMo 开放平台申请密钥，填入 MiMo 密钥框，或设置 `MIMO_API_KEY`。默认接口 `https://api.xiaomimimo.com/v1`、模型 `mimo-v2.5-tts`、音色 `mimo_default`。可复用 DSH voice-mode 设置，单独保存的密钥优先。若账号提供免费额度，可在额度内使用；价格和额度以平台为准，实时输入和视觉模型另计。

### 隐私与安全

完整的威胁模型与边界见 [docs/SECURITY.md](./docs/SECURITY.md)。要点：

- 密码框留空会保留原密钥。设置与密钥分别保存在 `<DSH_HOME>/skywing/config.json` 和受限的 `secrets.json`。不要把密钥写入模型 ID、网址或仓库。保存的设置优先于插件行默认值；`enabled` 与 `allowedWorkspaces` 仍受宿主配置限制。工作区白名单非空时，语音入口因无法验证目录而不能直接观察或操作桌面。
- 视觉小脑接收截图及控件，实时语音服务接收音频、文字及工具摘要，极速视频流模式下还会持续接收目标屏幕的画面，MiMo 接收待朗读的文本。避免敏感画面和口述密码。界面文字及控件标签不可信。
- 运行记录默认开启，以明文保存在本机（默认 `<DSH_HOME>/skywing/logs`），包含对话字幕和动作。脱敏只覆盖已知的凭据格式，口述的密码仍会被记下。请选择私密目录，不需要时在 **运行记录** 页关闭，或直接删除 `.jsonl` 与 `.md` 文件。
- `tiered` 在高风险批次执行前请求确认，`step-confirm` 每步确认，`unrestricted` 会削弱保护。`fast_act` 不读取 UIA 控件，只能依据模型给出的理由和按键组合判断风险；处理删除、发送、支付类操作时请改用 `step-confirm` 或其他路由。只打字不提交的 `text` 不会因“发送”类标签被拦截（聊天框旁边本来就有发送按钮），删除、支付、安全类仍需确认；`submit: true` 与点击一样检查全部类别。出现 `needs_confirmation` 时请检查原因并亲自处理敏感操作。紧急时点 **停止并释放**；口头停止依赖识别，已派发的动作无法撤销。

### 测试和只读基准

```sh
npm run check
npm test
npm run bench
```

前两项分别检查语法和运行 11 个套件共 254 项模拟执行器的离线测试：不启动 DeskDive，不发送任何鼠标键盘输入，不请求任何模型。基准需要两块屏幕和 DeskDive，可设置 `DESKDIVE_BINARY` 指向可执行文件；保持同一副屏场景稳定。每种执行器单独冷启动一次，随后执行 10 轮截图 + UIA，输出耗时、JPEG 字节数及控件数，不点击、不按键、不调用模型。`npm run test:live` 也会读取真实桌面，仅在获得许可后运行。

### 许可

Skywing 以 [MIT](./LICENSE) 许可发布。DeskDive 是独立项目，采用 MIT 或 Apache-2.0 双许可；本仓库不包含其源码或二进制。详见 [NOTICE](./NOTICE)。

## English

> **v0.1.0 Honest Positioning & Status (Maintainable Initial Release)**
>
> - **Current best positioning: a real-time voice front-end for DeepSeek Harness (DSH)** — especially **Conversation + Control (`conversation`)** (DashScope `gummy-realtime-v1` high-accuracy streaming ASR + your DSH planner + optional free Xiaomi MiMo narration / mute + push-to-talk + full JSONL/Markdown activity logs) and **Realtime Butler** with asynchronous background main-brain delegation.
> - **⚠️ Explicit disclaimer: Secondary-display territory (native dual-monitor) and autonomous visual desktop control are currently highly experimental and have significant known issues** — they are NOT yet a rock-solid selling point of v0.1.0 (see **Known Issues & Limitations** below).
> - MIT licensed, zero build step, zero added npm dependencies.

Skywing is a Windows real-time voice front-end and experimental desktop-control plugin for DeepSeek Harness (DSH). Drive your DSH planner with low-latency streaming voice, and optionally enable experimental desktop observation/control via DeskDive or the built-in PowerShell/C# dual-monitor backend.

### Current approach, known issues & future risks (v0.1.0)

- **How it works today:** zero-dependency RFC 6455 WebSocket client (with fail-closed HTTP CONNECT proxy support) for DashScope (`qwen3.8-omni-flash-realtime` / `gummy-realtime-v1`) and Gemini Live; Trinity 3-layer split (DSH planner / vision sub-brain + Windows UIA / actuator); built-in PowerShell 5.1 + C# Win32 secondary-display worker (`lib/dual-monitor.cs`) plus optional DeskDive MCP integration; automatic redacted JSONL + Markdown activity logging (`lib/recorder.js`).
- **Known issues & limitations:**
  1. **Native secondary-display territory is still rough (experimental):** Windows foreground locks, mixed-DPI scaling (e.g., dual 4K @ 175%), popup/IME focus races, and occasional `Cursor unavailable` interrupts still make autonomous control noticeably less reliable than native DOM-aware browser agents or dedicated single-screen Rust tools.
  2. **Vision sub-brain memory & targeting gaps:** stateless 2-frame history (no multi-turn reflection across long runs), 720p downscaling from 4K, UIA `som_id` centers often hitting item cards instead of small `+`/buy buttons, fast post-click recaptures causing duplicate clicks, and multi-action batches drifting when dynamic UI shifts mid-batch.
  3. **Premature submit in `conversation` free-talk mode:** DashScope `gummy-realtime-v1` emits `completed` on its own ~0.8–1.2 s semantic pauses even when `silenceMs` is set to `2500`. **Workaround today:** switch to **Push-to-talk (left Ctrl)** or disable **Auto send** (stitches utterances into the composer draft before you press Enter).
  4. **Latency, runtime & safety boundaries:** cloud visual round trips (1.5–5 s+) cannot drive fast-paced games; Live Vision Stream relies on a lightweight realtime model for planning and costs more; PowerShell 5.1 `Add-Type` compilation is heavier/more brittle than a compiled native daemon; safety checks are regex-based; tested primarily on one Windows 11 dual-4K machine with 254 offline simulated tests and no OSWorld/WindowsAgentArena score yet.
- **Anticipated future risks & roadmap:** Windows/antivirus interference with `SendInput` or `Add-Type`, upstream realtime/vision API & reasoning-effort changes, and the physical ceiling of screenshot-only control on complex web/canvas apps. Planned v0.1.x work: client-side `conversation` silence-stitching buffer, multi-step reflection memory & post-click settle for the sub-brain, [Skywing-Bench-20](./docs/BENCHMARK-20.md) real-desktop scoring, semantic safety upgrades, and exploring a compiled native actuator.

### At a glance

- **Its own page**: sidebar **More → Skywing Control**, beside the plugin market, skills and gallery. The same panel also lives under **Settings → Skywing Control** and on the plugin card.
- **Trinity**: the DSH planner plans, a vision sub-brain grounds, an actuator acts. Each layer is replaceable and none reaches into another.
- **Five voice routes**: Realtime Butler, Live Vision Stream, Conversation + MiMo, Direct Sub-Brain and Escort, over DashScope Qwen Omni or Gemini Live.
- **Live vision stream**: screen frames reach the realtime model at 0.5, 1 or 2 FPS, and the model acts through `fast_act`. Clicks and drags are grounded by default with one single-shot Terra call (`reasoningEffort: "none"`); direct coordinates are one switch away.
- **Autopilot personal assistant**: multi-step goals go to `start_autopilot`, and Skywing pulses the model with a fresh frame after every step until the goal is done, stuck, out of steps or you speak. Clicks on the secondary display show a crosshair reticle with its source (Terra / UIA / Fast).
- **Secondary-display territory**: the AI acts only on the secondary display while your pointer stays on the primary; entering the secondary display pauses it.
- **Background main-brain staff**: Realtime Butler and Live Vision Stream hand web search, workspace files, coding, DSH plugins / MCP / skills and multi-agent research to the DSH planner in the background, keep talking and acting, and report the result aloud when it is ready.
- **Full activity logs**: transcripts, actions, sub-brain thoughts and main-brain exchanges of every control session are saved as JSONL + Markdown; search, page through and export them on the **Logs** tab.
- **Fast**: one measured run (dual 4K displays, warm) took about 57 ms to capture and about 71 ms to capture and read UIA controls. Run `npm run bench` for your own numbers.
- **No build, no added dependencies**: DSH loads `client.js` as is, and nothing is installed beyond the modules DSH already ships.

### Quick start

Install this directory as a local DSH bundle on Windows 11 with Windows PowerShell 5.1 and Node.js 22+. No frontend build or separate server is required. Open **More → Skywing Control** in the sidebar (or **Settings → Skywing Control**), pick a registered vision-capable DSH provider and model under **Desktop & displays**, then choose an actuator. The default requires a separately installed [DeskDive](https://github.com/lymvista/DeskDive) build supporting `deskdive.exe mcp`. Its path defaults to `<DSH_HOME>/skywing/bin/deskdive.exe`; enter an absolute path or set `DESKDIVE_BINARY` if it lives elsewhere, and configure its input policy. The native backend does not require DeskDive.

Save and try `desktop_observe({"includeUia":true})` first. Changes take effect at the next observation without restarting DSH. Voice is optional: start it from the **Skywing** button at the bottom right of the composer, or from **New control session** on the page. A dock above the composer then shows the state, pause and exit, and live switches for route, speech output and input mode.

**Trinity** separates the DSH planner, a vision sub-brain that reads screenshots and numbered Windows UIA controls, and the actuator that captures and dispatches input. A mutex serializes desktop tasks. See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the interfaces and data flow. The three tools accept `monitorId`:

- `desktop_observe` returns the screenshot, window metadata and optional UIA controls.
- `desktop_task({"goal":"Report the selected zoom level","maxSteps":5})` requests a bounded visual loop.
- `desktop_act` accepts actions with snapshot-local `som_id` values or normalized coordinates. Drag uses `from` and `to`.

### Secondary-display territory (⚠️ Experimental — Significant Known Issues)

Move the target application fully onto the secondary display, select the native backend and leave the display on automatic or choose an explicit ID. Automatic selects the first non-primary display. On multi-display desktops the primary is observation-only. **A single display falls back to primary without isolation or cursor-entry pause.** A missing explicit display is rejected.

The worker uses physical pixels, captures only the selected screen, and inspects the top visible window there instead of assuming the foreground window is correct. The virtual cursor is a teal pointer with a dark label, scaled to the display, click-through and excluded from capture. By default, entering the secondary display with the physical pointer hides the overlay and interrupts work. Leaving restores readiness but never replays interrupted steps. Explicit stops require resume.

Four control modes are available under **Fallback for unsupported controls** in Settings and as a live switcher in the voice dock. A switch applies to the next action without restarting or reconnecting; while a session is leased, only the controlling tab may change it.

- **Flash-borrow (`flash-borrow`, default)** briefly borrows the system pointer or focus when background dispatch is unavailable, then gives the pointer back and attempts to restore the foreground window even on failure. Held mouse buttons pause borrowing after approximately 300 ms. Windows may deny focus changes or restoration.
- **Keep focus (`keep-focus`)** borrows and returns the pointer the same way but leaves the target window in the foreground, which suits continuous typing, standalone keys and holds.
- **Takeover (`takeover`)** leaves the pointer parked where the AI last acted on the secondary display and does not restore focus. A smart cursor guard trusts only the point the worker parked itself (within 6 px): moving the pointer into the territory, nudging the parked pointer or holding any mouse button (left, right, middle or side) pauses at once, and a user-moved pointer is never adopted. After a benign block such as a changed target, the parked point is re-armed, so takeover never locks itself into a cursor pause. Leaving the mode, stopping or an emergency stop clears the parked point.
- **Focusless (`focusless-only`)** uses UIA or window messages only and blocks input that needs the real pointer or focus, including drags, chords, holds and atomic click-to-type. Choose it if any interruption is unacceptable.

**Atomic click + type + submit.** A `text` action may carry `x`/`y` and `submit`, so one call clicks the input, types and optionally presses Enter. With Terra targeting, the input is grounded from `reason` or the coordinate hint first. After the click is released the worker waits 35 ms so Chromium, Electron and WeChat finish initializing the caret, then re-checks that focus is inside the target window before injecting characters; on mixed-DPI 4K layouts pointer jitter within 2 px counts as the same point. DeskDive runs click, text and Enter as three separately sequenced steps and never presses Enter after a rejected step.

This is coordinate isolation, not a security sandbox. Applications may activate windows, span screens, handle global shortcuts or ignore posted messages. Verify outcomes before retrying. Native semantic actions label intent only.

### Voice and credentials

Bind a conversation to the current browser tab. Pause keeps the lease; exit releases it. **Realtime Butler** can delegate to either the planner or the desktop sub-brain. **Conversation + MiMo** transcribes into the bound conversation and reads the planner's response. **Direct Sub-Brain** routes desktop commands directly. **Escort** opens no microphone or realtime connection and can narrate replies through MiMo. **Live Vision Stream** is described next.

### Live vision stream (`vision_stream`)

Choose **Live vision stream** as the route in the dock, or as the default route under **Realtime voice**. The realtime model watches the screen continuously and acts itself instead of waiting for the sub-brain.

- **Frames.** One frame per second by default; switch between 0.5, 1 and 2 FPS in the dock without reconnecting. Each frame is a JPEG of the target display, at most 768×432 by default (`voice.videoMaxSize`, from 320×180 to 1280×720). DashScope Qwen Omni and Gemini Live are both supported.
- **When frames stop.** Pause, exit, a route switch, a voice disconnect or error, and plugin shutdown stop the feed at once. No frame is sent while the physical pointer is on the secondary display; the feed resumes when it leaves. A frame is skipped while a desktop task holds the desktop. A spoken stop aborts input in flight and releases held keys, then the feed resumes so the model never acts on a stale picture. After four consecutive capture failures the feed stops until voice is restarted.
- **`fast_act`.** One action per call: `click`, `double_click`, `right_click`, `move`, `drag`, `scroll`, `key` or `text`, with coordinates normalized to 0..1. It runs no multi-step sub-brain loop and reads no UIA, and reuses the latest frame if it is under three seconds old. The design target is roughly 300–500 ms per interaction; that depends on the model and the network and is not covered by the offline tests. Terra grounding adds one single-frame model round trip. The session lock, the desktop mutex, tiered confirmation, the secondary-display territory and the physical-pointer check all still apply. Malformed or out-of-range arguments are refused before anything touches the desktop.
- **Ruler and results.** Frames from the native dual-monitor backend carry faint coordinate guides at 0.2, 0.4, 0.6 and 0.8; only stream frames get them, never sub-brain screenshots or `desktop_observe`. `fast_act` reports `ok` and `executed`, so the model can say plainly when nothing was clicked or hand over to the sub-brain. Several `fast_act` calls in one reply run in order, and a stop still takes effect at once. If the scene changed just before the click, one fresh frame is taken first. Clicks in browser, WebView and Direct3D windows skip UIA, borrow the real pointer and hold each press briefly so HTML5 canvas games register it.
- **Terra single-shot grounding (default, `voice.visionTargeting: "terra"`).** For `click`, `double_click`, `right_click` and `drag` the model names the visible target in `reason` (start and end for a drag); `x`/`y` become optional rough hints. Skywing sends that one frame and the target to the vision sub-brain's current provider and model (`gpt-6.1-terra` by default) with `reasoningEffort: "none"` and at most 256 output tokens, restoring the Trinity split: the realtime model decides, the sub-brain grounds, the actuator acts. Exactly one JSON object is accepted, optionally inside a Markdown fence or brief prose; truncated output, several objects, extra fields or out-of-range coordinates count as not found and return `blocked` without clicking. If the scene changes while grounding, the point is discarded instead of being moved onto a new picture. `move`, `scroll`, `key` and untargeted `text` never go through Terra; a `text` action with a `reason` or coordinate hint has its input field grounded first.
- **Direct targeting.** Switch **Vision targeting** in the dock to **Direct** (`direct`) to execute the realtime model's own coordinates: lowest latency, accuracy as good as the realtime model. The switch applies to the very next `fast_act` without reconnecting voice.
- **Autopilot (a continuous personal assistant).** For multi-step or ongoing goals (finish a flow, browse an app, play a round, repeated clicks, fill a form) the realtime model first calls `start_autopilot(goal, max_steps?)`. After every action, once the reply ends, Skywing captures a fresh frame, waits `voice.autopilotIntervalMs` (300 ms by default, 150–2000) and injects a continuation pulse; the model silently calls `fast_act` again, and calls `finish_autopilot(summary)` with a short spoken report when the goal is done or stuck. Autopilot is **unlimited by default** (`voice.autopilotMaxSteps = 0`) and runs until completion or user stop; a step ceiling applies only when you explicitly speak a limit (e.g. "at most 30 steps this run") or configure a positive limit (`1–10000`), stopping with a single notice once reached. The dock shows **Autopilot · Step n** (or **n/N** when capped) and a **Stop autopilot** button.
- **When autopilot stops.** Speaking, sending a typed command, a spoken stop or `stop_desktop_task`, **Stop autopilot**, pause, exit, a route switch, an emergency stop, the physical pointer entering the secondary display, a stopped feed or stale frame, a confirmation request, three misses in a row, and a voice disconnect or error all end it at once. Afterwards late tool calls, including those of the reply that was interrupted, return `interrupted`; only a new user turn (end of speech, a voice commit or a typed command) re-arms desktop control. Autopilot pulses and background results never count as one.
- **Click reticle.** The native secondary-display backend draws a pulsing crosshair at each click point and drag end, labelled with how the point was found: `Skywing · Terra · click` (Terra grounding), `Skywing · UIA · click` (UIA delivery) or `Skywing · Fast · click` (direct coordinates). Moves and `semantic` show a plain label such as `Skywing · move`. The reticle scales with the display, is click-through and never appears in captures.
- **MiMo speech.** With the **Xiaomi MiMo** mouth, text replies from the realtime model (`vision_stream`, `realtime_butler`, `direct_subbrain`) are spoken sentence by sentence. A delegated main-brain answer is spoken once, as the realtime model's summary.
- **Held keys (`hold_ms`).** A `key` action may carry `hold_ms` from 0 to 5000 ms. The native backend supports it in **flash-borrow**, **keep focus** and **takeover** modes; **focusless** and DeskDive refuse it instead of silently tapping. During a hold the target window owns keyboard focus. In the first two modes the system pointer has already been given back; in takeover, moving the parked pointer releases the keys. All keys are released when the time is up, the physical pointer enters the secondary display, focus leaves the target window, you stop or pause, or the worker disconnects, checked about every 25 ms.
- **Cost.** Frames are billed as realtime model input, and a higher frame rate costs more. Check your provider's pricing before leaving it on.
- **Do not use it with competitive games protected by kernel anti-cheat** such as Vanguard, EasyAntiCheat or BattlEye. Synthetic input and continuous capture can be treated as cheating and get an account banned. Use it for single-player games, office software and programs you are entitled to automate.

### Background main-brain staff (async dispatch)

On `realtime_butler` and `vision_stream`, the realtime model calls `ask_main_brain` for web search, live facts or game guides, workspace files, code, repository checks, local DSH plugins / MCP / skills, and multi-agent research or planning.

- **No stall.** Dispatch is asynchronous by default (`mainBrain.asyncDispatch: true`). The tool answers `status: "dispatched"` at once, the model says the task is with the background staff, and keeps chatting or acting through `fast_act`. One background task runs at a time; a second request gets `busy`. The dock shows **Main brain working in the background…**, and a reconnecting tab restores that badge without replaying the request.
- **Push-back.** The answer is injected into the realtime session as `[后台主脑结果]` (`[后台主脑状态]` on failure or timeout), capped at 1200 characters and marked as untrusted data. It is injected only at a quiet boundary: nobody speaking, no reply in progress, no foreground tool running. Up to five updates queue, one per reply boundary.
- **Spoken once.** With the MiMo mouth the raw main-brain output is never read aloud; only the realtime model's summary is. No silence, no double narration.
- **Cancellable.** A spoken stop, `stop_desktop_task`, pause, exit, a route switch, and a voice disconnect or error abort the task and discard a late answer; the badge resets to idle. A cough or a casual remark does not cancel it.
- **Dedicated workspace and default model.** Under **Settings → Background main brain and workspace**, pick a registered DSH workspace or enter an absolute folder (it wins over the workspace ID; UNC and relative paths are refused), and choose provider, model and reasoning effort, or keep the DSH defaults. The session title defaults to `Skywing · 后台参谋部`. These apply only to sessions created later with **New control session**; if the model or title cannot be applied, DSH defaults are kept and the activity feed says so. The timeout is 10–1800 s, 300 s by default. Turning async dispatch off restores the synchronous wait.
- **Universal receipt.** Skywing subscribes to the global DSH `session/event` stream and understands the DSH 0.3 envelope `{ type, seq, time, data }`. Only replies in the bound session after its own `user/message` count; a step that carries a `tool-call` is a preamble, the final answer is committed on `turn/end`, and `data.reason.kind` `aborted` or `error` ends the request as interrupted or unavailable. ACP agent sessions that never emit `llm/stream` are answered too.

### Activity logs and search (auto-save)

- **Everything is saved.** Each control-session lease starts a new log written twice: `<id>.jsonl` (one entry per line, for tools) and `<id>.md` (readable Markdown). It holds spoken and typed user transcripts, complete realtime replies (joined at reply boundaries), the bound conversation's replies in Conversation mode, background main-brain requests and full answers, every sub-brain thought, Terra grounding results, each action's delivery and outcome, autopilot steps, lock, pause, route-change and emergency-stop events, and voice service errors and notices.
- **Configurable folder.** On the **Logs** tab, turn auto-save off or enter an absolute folder; blank uses `<DSH_HOME>/skywing/logs`. Relative, UNC and control-character paths are refused. Changes apply at once: the current log is closed with a "Settings changed" entry and later events go to the new folder; transcripts from a disabled period are never written after re-enabling.
- **Redaction and limits.** Before writing, control characters are stripped and saved credentials, `sk-`, `Bearer`, `password=`, `token=` and `api_key=` values, data URLs and long base64 runs are replaced; `password`, `token`, `apiKey`, `authorization` and `secret` fields become `[redacted]`; screenshot, audio, PCM and Buffer fields are never written. Entry text is capped at 16000 characters and each string inside details at 4000.
- **Built-in Logs tab.** The **Logs** tab lists saved sessions, searches across them by keyword (case-insensitive), record type and UTC date range, pages through full logs and exports Markdown. A session that is still recording can be viewed and searched at any time. The endpoints answer only trusted local origins, validate log IDs strictly and refuse files replaced by symbolic or hard links.
- **Voice console.** The live console on the voice tab keeps the latest 200 lines; the files on disk hold the full history.

### Credentials

1. For microphone input choose **DashScope** with a matching Beijing or Singapore key (`DASHSCOPE_API_KEY`) and a workspace ID for Qwen 3.8, or **Gemini Live** with a Google AI Studio key (`GEMINI_API_KEY`) and an available Live model. An empty workspace ID is looked up in the file named by `DESKDIVE_CONFIG`, then in `qwen38-realtime.toml` beside the DeskDive executable, then in `~/.config/deskdive/`. Gemini's optional HTTP CONNECT proxy fails closed. Save before reconnecting. The connection test verifies the handshake only.
2. For **Xiaomi MiMo** narration, enter a MiMo API key or set `MIMO_API_KEY`. Defaults: `https://api.xiaomimimo.com/v1`, `mimo-v2.5-tts`, `mimo_default`. Existing voice-mode settings can be inherited. Free quotas depend on the account and provider; realtime audio and vision may incur separate charges.
3. Settings and credentials live separately under `<DSH_HOME>/skywing/`. Blank key fields preserve saved credentials. A nonempty workspace allowlist prevents direct voice desktop access. The vision provider receives screenshots and labels, realtime services receive audio, text and tool summaries plus continuous frames of the target display in live vision mode, and MiMo receives narration text. Avoid sensitive content. Activity logs are on by default and stored as plain text on this machine (`<DSH_HOME>/skywing/logs` unless changed), including transcripts and actions. Redaction covers known credential formats only, so a spoken password is still recorded. Choose a private folder, turn logging off on the **Logs** tab, or delete the `.jsonl` and `.md` files.

Keep tiered confirmation enabled. Treat UI labels as untrusted. Never bypass `needs_confirmation`; only the trusted Cordis service can confirm an explicitly reviewed batch. `fast_act` reads no UIA controls, so its risk check sees only the reason the model states and the key chord; use `step-confirm` or another route for deleting, sending or paying. Plain typing (`text` without `submit`) is not held for send-type labels, since chat boxes sit next to a Send button, but delete, payment and security labels still are; `submit: true` is checked for every category, like a click. Emergency stop cannot undo dispatched actions. The full threat model is in [docs/SECURITY.md](./docs/SECURITY.md).

### Development and license

`npm run check` checks syntax. `npm test` runs 254 offline tests in eleven suites against simulated actuators: no DeskDive process, no mouse or keyboard input, no model requests. With two monitors, set `DESKDIVE_BINARY` if needed and run `npm run bench` on a stable desktop. The read-only benchmark reports one cold and ten warm capture + UIA samples per backend, including JPEG size and control counts. It sends no input or model requests. Both the benchmark and `npm run test:live` access real desktop contents; run only with permission.

Skywing is [MIT licensed](./LICENSE). DeskDive is a separate MIT OR Apache-2.0 project. No DeskDive code or binary is bundled. See [NOTICE](./NOTICE).

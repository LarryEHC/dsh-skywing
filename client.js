window.__ModuleLoader__.load({
  id: 'dsh-skywing',
  factory(require) {
    const { createElement: h, useEffect, useState, useRef } = require('react');
    const NS = 'dsh-skywing', API = '/skywing/api/';
    const zh = {
      logs: '运行记录', logSave: '自动保存全部记录', logDir: '自动保存目录', logHint: '留空使用默认目录。对话和动作将以明文保存为 JSONL 和 Markdown，请选择私密目录。',
      logKeyword: '关键词', logFilter: '记录类型', logFrom: '开始日期 (UTC)', logTo: '结束日期 (UTC)', logSearch: '搜索', logClear: '清空',
      logAll: '全部', logTranscript: '对话字幕', logAction: '控屏与瞄准', logThought: '小脑思考', logAutopilot: '自动驾驶', logMain: '后台主脑', logSystem: '系统',
      logSessions: '已保存的会话', logMatches: '匹配记录', logCount: '条记录', logExport: '导出 Markdown', logBack: '返回列表', logMore: '加载更多', logNone: '没有符合条件的记录',
      nav: 'Skywing 控屏与语音', tagline: 'DSH 主脑规划 · 视觉小脑定位 · 原生执行器落地，可用实时语音指挥，也可只占用副屏。',
      desktop: '桌面与双屏', voice: '实时语音', status: '状态与诊断',
      locked: '已锁定', unlocked: '未锁定', newSession: '新建控屏对话', stopRelease: '停止并释放', backToSession: '回到控屏对话',
      mainBrainCard: '后台主脑与工作区', mainBrainDesc: '点击「新建控屏对话」时，在下方选定的工作区下新建绑定对话并选用指定主脑模型（已有对话不受影响）。',
      mainWorkspace: '目标工作区（在其下新建对话）', firstWorkspace: '自动（首个工作区）', mainFolder: '自定义文件夹路径（可选，优先于上方工作区）', folderHint: '留空则使用上方选中的工作区',
      mainProvider: '后台主脑渠道', keepModel: '沿用 DSH 当前模型', mainModel: '后台主脑模型', mainEffort: '后台思考档位', keepEffort: '沿用默认',
      mainTimeout: '后台任务超时 (秒)', mainAsync: '异步后台派单（不卡顿，跑完自动语音汇报）', dockBackground: '后台主脑处理中…',
      brainTitle: '视觉小脑', brainDesc: '看屏幕并决定下一步动作的模型。选一个支持图像输入的渠道与模型。',
      actuatorTitle: '执行器与屏幕', actuatorDesc: '动作如何落到桌面，以及操作哪一块屏幕。',
      actuatorMode: '执行器模式', singleMode: 'DeskDive（单光标默认）', dualMode: '副屏双光标领地（原生无焦点 + 瞬借瞬还）',
      fallback: '顽固控件兜底策略', borrow: '无感瞬借', keepFocus: '焦点驻留', takeover: '接管鼠标', focusless: '纯无焦点',
      virtualCursor: '显示副屏 AI 虚拟光标', pauseOnCursorEnter: '物理鼠标进入副屏自动暂停',
      autoMonitor: '自动（全桌面 / 副屏）', primaryMonitor: '主屏', secondaryMonitor: '副屏', screens: '检测到的屏幕',
      cursorPause: '副屏领地状态', cursorInside: '物理鼠标在副屏，已暂停', cursorOutside: '未因鼠标暂停',
      voiceTitle: '语音会话', voiceDesc: '路由决定谁来听、谁来做；播报嘴决定谁来说。保存后在下一次连接生效。',
      asrModel: '百炼实时语音识别模型', asrHint: '对话+控屏搭配静音或 MiMo 时使用，按百炼独立实时语音识别计费。', voiceError: '语音服务错误：', voiceNotice: '语音服务提示：',
      inputMode: '说话方式', bargeInMode: '打断方式', silenceMs: '思考停顿静音时长 (ms)', silenceHint: '1500ms 默认 / 2500ms 慢思考 / 4000ms 长停顿', routeMode: '默认路由', speechOutputMode: '默认播报嘴', autoSend: '自动发送', mimoVoice: 'MiMo 音色', mimoBaseUrl: 'MiMo 接口地址', mimoModel: 'MiMo 模型',
      routeVision: '极速视频流 (高帧率直驱)', videoFps: '视频帧率', visionLive: '视频流', visionPaused: '鼠标在副屏已停推',
      visionTargeting: '视频流瞄准方式', aimTerra: 'Terra 精准瞄准（推荐）', aimDirect: '极速直点（实时模型）',
      autopilotMaxSteps: '自动驾驶最大步数', autopilotMaxStepsHint: '0 = 无限（默认持续到完成；随时可口头限步、说话打断或鼠标进副屏急停）', pilotStep: '自动驾驶 · 第 {step} 步', stopPilot: '停自动驾驶',
      visionHint: '视频流模式会持续向语音服务发送屏幕画面。帧率越高费用越高，请勿用于受反作弊保护的游戏。',
      route_realtime_butler: '实时管家 (0.3s秒回)', route_conversation: '对话+控屏 (主脑前台)', route_direct_subbrain: '极速纯控屏', route_escort_only: '0费护航',
      input_toggle: '自由说 · 停顿发送', input_hold: '按住说话 · 松手才发', barge_auto: '自动发声打断', barge_manual: '手动打断',
      mouth_mimo: '小米 MiMo (免费)', mouth_mute: '静音省钱', mouth_realtime: 'Realtime 原生',
      help: '配置指南', help1: '先选择 DSH 渠道（chatgpt、codex-link、antigravity、qianwen 等），再选支持视觉的模型。列表缺失时可手填 ID。',
      help2: '百炼：选北京或新加坡，填写对应 API Key。3.8 需要工作空间 ID，可自动检测；3.5 Flash 无需填写。',
      help3: 'Gemini Live：使用 Google AI Studio 的 Gemini API Key，可设置 HTTP 代理，如 http://127.0.0.1:18002。模型需在账号中可用。',
      help4: '仅文字控屏时不用开启语音，不产生实时语音费用。保存后下次任务或语音连接生效。',
      provider: '小脑渠道', model: '模型', custom: '自定义 ID', effort: '思考档位', safety: '安全模式', monitor: '默认屏幕', all: '全桌面',
      uia: '启用 UIA 控件定位', batch: '每批最多动作', steps: '默认最大步数', path: 'DeskDive 程序路径',
      save: '保存', discard: '撤销改动', saved: '已保存，下次任务或连接生效，无需重启 DSH。', error: '操作失败，请检查配置和连接。', loading: '正在读取…',
      kind: '语音服务', region: '区域', workspace: '工作空间 ID', speaker: '音色', audioOnly: '仅音频输入（视频流模式除外）', proxy: 'HTTP 代理（可选）',
      detected: '已检测 ••••', empty: '未检测到', key: 'API Key（留空保留）',
      keyDashscope: '阿里云百炼 API Key（独立保存，不影响 Gemini）', keyGemini: 'Google Gemini API Key（独立保存，不影响百炼）',
      credDashscope: '百炼 Key', credGemini: 'Gemini Key', credMimo: '小米 MiMo', configured: '已配置', notConfigured: '未配置', reused: '已复用 voice-mode',
      mimoTitle: '小米 MiMo 语音播报', mimoDesc: '免费的播报嘴：实时语音只负责收音转字，主脑回复交给 MiMo 朗读。',
      mimoKey: '小米 MiMo API Key', mimoKeyHint: '留空保留或自动复用', mimoPlatform: '小米 MiMo 开放平台',
      mimoStep1: '登录并创建免费 API Key（额度以平台为准）。',
      mimoStep2: '粘贴到上方「小米 MiMo API Key」并保存。密钥仅存于本机 ~/.dsh/skywing/secrets.json，不写入仓库，仅向所配置的语音接口发送鉴权。更换自定义地址时请重新输入密钥。',
      mimoStep3: '将播报嘴设为「小米 MiMo（免费）」，实时语音仅收音转字，主脑回复交给 MiMo 朗读。已配置 dsh-voice-mode 可直接复用，无需重填。',
      consoleTitle: '语音控制台', consoleDesc: '实时转写、管家回复与桌面动作。', consoleEmpty: '暂无记录。开启控屏对话后，这里显示实时转写与动作。',
      start: '开启实时语音控屏', stop: '停止语音', emergency: '一键急停',
      privacy: '开启后会发送麦克风音频、任务结果（包括委托主脑的回复摘要）与所请求的窗口标签给语音服务。控屏小脑另行接收截图。',
      diagTitle: '运行状态', diagDesc: '桌面锁、执行器与屏幕的实时快照，每隔几秒刷新。',
      mutex: '桌面锁', busy: '使用中', idle: '空闲', running: '已启动', off: '未启动', on: '已启用', unsupported: '不可用', test: '测试连接（仅握手）',
      connecting: '连接中', listening: '聆听中', speaking: '播报中', executing: '执行中', failure: '连接异常', send: '发送文字', user: '你', assistant: '管家', action: '系统',
      dirty: '请先保存改动', stopped: '已发送急停', retry: '重新读取',
      dockPaused: '已暂停（点恢复继续）', dockExecuting: '控屏执行中', dockMimo: 'MiMo 播报中', dockThinking: '主脑处理中', dockEscort: '0费护航中',
      dockSpeaking: '实时播报中', dockOffline: '语音未连接', stitchPending: '等待停顿拼接… ', pause: '暂停', resume: '恢复', exit: '退出控屏', routeLabel: '路由模式', mouthLabel: '播报嘴',
      holdHint: '松手发送，Esc 取消', holdActive: '松手发送 · Esc 取消', holdIdle: '按住说话 (或长按 Ctrl)', pauseShort: '停顿',
      btnOther: 'Skywing 正在另一对话运行中，请先停止后再切换', btnPaused: '已暂停 · 点恢复', btnActive: '控屏中 · 点暂停', btnStart: '开启 Skywing 控屏',
      errLocked: 'Skywing 正在另一对话或标签页运行中。', errNoSession: '当前界面尚未建立对话，请先点进一个对话后再开启 Skywing。',
      errOpen: '请从会话列表打开控屏对话', errOp: 'Skywing 操作失败，请检查连接和配置。', errMic: '麦克风或实时连接失败，请检查权限与凭据后重试。', errMicEnded: '麦克风输入流中断',
      errDispatch: '未能发送到控屏对话', errDispatchSession: '未能发送到控屏对话，请检查会话。', errVoice: '语音服务连接异常，请检查网络、代理或凭据。', reconnecting: '正在重连 Skywing…',
    };
    const en = {
      logs: 'Logs', logSave: 'Automatically save all activity', logDir: 'Save directory', logHint: 'Leave blank for the default folder. Choose a private location: transcripts and actions are saved as plain text in JSONL and Markdown.',
      logKeyword: 'Keyword', logFilter: 'Record type', logFrom: 'From (UTC)', logTo: 'To (UTC)', logSearch: 'Search', logClear: 'Clear',
      logAll: 'All', logTranscript: 'Transcripts', logAction: 'Actions & targeting', logThought: 'Sub-brain thoughts', logAutopilot: 'Autopilot', logMain: 'Main brain', logSystem: 'System',
      logSessions: 'Saved sessions', logMatches: 'Matching records', logCount: 'entries', logExport: 'Export Markdown', logBack: 'Back to list', logMore: 'Load more', logNone: 'No records found',
      nav: 'Skywing Control', tagline: 'DSH plans, a vision sub-brain grounds, a native actuator acts. Drive it by voice, or confine it to a secondary display.',
      desktop: 'Desktop & displays', voice: 'Realtime voice', status: 'Status & diagnostics',
      locked: 'Locked', unlocked: 'Not locked', newSession: 'New control session', stopRelease: 'Stop and release', backToSession: 'Back to control session',
      mainBrainCard: 'Background main brain and workspace', mainBrainDesc: 'New control sessions are created inside the selected workspace with this default model. Existing sessions are unchanged.',
      mainWorkspace: 'Target workspace (new session location)', firstWorkspace: 'Automatic (first workspace)', mainFolder: 'Custom folder path (optional, overrides workspace)', folderHint: 'Leave blank to use the selected workspace',
      mainProvider: 'Background provider', keepModel: 'Keep current DSH model', mainModel: 'Background model', mainEffort: 'Background reasoning effort', keepEffort: 'Use default',
      mainTimeout: 'Background timeout (seconds)', mainAsync: 'Run in the background and announce results when ready', dockBackground: 'Main brain working in the background…',
      brainTitle: 'Vision sub-brain', brainDesc: 'The model that reads the screen and decides the next action. Pick a provider and model with image input.',
      actuatorTitle: 'Actuator & displays', actuatorDesc: 'How actions reach the desktop, and which display they target.',
      actuatorMode: 'Actuator mode', singleMode: 'DeskDive (single cursor, default)', dualMode: 'Secondary display (native background + flash borrow)',
      fallback: 'Fallback for unsupported controls', borrow: 'Flash-borrow', keepFocus: 'Keep focus', takeover: 'Takeover', focusless: 'Focusless',
      virtualCursor: 'Show virtual AI cursor', pauseOnCursorEnter: 'Pause when the physical cursor enters the secondary display',
      autoMonitor: 'Automatic (full desktop / secondary)', primaryMonitor: 'Primary', secondaryMonitor: 'Secondary', screens: 'Detected monitors',
      cursorPause: 'Cursor territory', cursorInside: 'Paused: physical cursor on secondary display', cursorOutside: 'No cursor pause',
      voiceTitle: 'Voice session', voiceDesc: 'The route decides who listens and who acts; the speech output decides who talks. Applies on the next connection.',
      asrModel: 'DashScope real-time ASR model', asrHint: 'Conversation + control with muted or MiMo output uses separately billed DashScope streaming ASR.', voiceError: 'Voice service error: ', voiceNotice: 'Voice service notice: ',
      inputMode: 'Input mode', bargeInMode: 'Interruption mode', silenceMs: 'Silence duration (ms)', silenceHint: '1500ms default / 2500ms thinking / 4000ms long pause', routeMode: 'Default route', speechOutputMode: 'Default speech output', autoSend: 'Auto send', mimoVoice: 'MiMo voice', mimoBaseUrl: 'MiMo base URL', mimoModel: 'MiMo model',
      routeVision: 'Live vision stream (fast direct)', videoFps: 'Video frame rate', visionLive: 'Live video', visionPaused: 'Stream paused: cursor on secondary display',
      visionTargeting: 'Vision targeting', aimTerra: 'Terra precision (recommended)', aimDirect: 'Direct (realtime model)',
      autopilotMaxSteps: 'Autopilot step limit', autopilotMaxStepsHint: '0 = unlimited (runs until done; speak a step limit, interrupt or move cursor to secondary display to stop)', pilotStep: 'Autopilot · Step {step}', stopPilot: 'Stop autopilot',
      visionHint: 'Live vision continuously sends screen frames to the voice provider. Higher FPS costs more. Avoid games with anti-cheat protection.',
      route_realtime_butler: 'Realtime butler (0.3 s replies)', route_conversation: 'Conversation + control (main brain)', route_direct_subbrain: 'Direct desktop control', route_escort_only: 'Escort only (no voice cost)',
      input_toggle: 'Open mic · send on pause', input_hold: 'Hold to talk · send on release', barge_auto: 'Interrupt by speaking', barge_manual: 'Manual interruption',
      mouth_mimo: 'Xiaomi MiMo (free)', mouth_mute: 'Muted', mouth_realtime: 'Realtime native',
      help: 'Setup guide', help1: 'Choose a DSH provider (chatgpt, codex-link, antigravity, qianwen) and a vision model, or enter IDs manually.',
      help2: 'DashScope: select Beijing or Singapore and use the matching API key. 3.8 needs a workspace ID (auto-detection supported); 3.5 Flash does not.',
      help3: 'Gemini Live: use a Google AI Studio API key and an available model. Optional HTTP proxy: http://127.0.0.1:18002.',
      help4: 'For text-only desktop tasks, leave voice stopped. No realtime voice fees apply. Save before the next task or voice connection.',
      provider: 'Provider', model: 'Model', custom: 'Custom ID', effort: 'Reasoning effort', safety: 'Safety mode', monitor: 'Default monitor', all: 'Full desktop',
      uia: 'Enable UIA targeting', batch: 'Max batch actions', steps: 'Default max steps', path: 'DeskDive executable',
      save: 'Save', discard: 'Discard', saved: 'Saved for the next task or connection. No DSH restart required.', error: 'Request failed. Check settings and connection.', loading: 'Loading…',
      kind: 'Voice provider', region: 'Region', workspace: 'Workspace ID', speaker: 'Voice', audioOnly: 'Audio input only (except live vision)', proxy: 'HTTP proxy (optional)',
      detected: 'Detected ••••', empty: 'Not detected', key: 'API key (blank to keep)',
      keyDashscope: 'DashScope API key (stored separately from Gemini)', keyGemini: 'Gemini API key (stored separately from DashScope)',
      credDashscope: 'DashScope key', credGemini: 'Gemini key', credMimo: 'Xiaomi MiMo', configured: 'Configured', notConfigured: 'Not configured', reused: 'Reused from voice-mode',
      mimoTitle: 'Xiaomi MiMo speech output', mimoDesc: 'A free speech output: realtime voice only transcribes, and MiMo reads the main brain reply aloud.',
      mimoKey: 'Xiaomi MiMo API key', mimoKeyHint: 'Blank to keep or reuse', mimoPlatform: 'Xiaomi MiMo Open Platform',
      mimoStep1: 'Sign in and create a free API key (quota is set by the platform).',
      mimoStep2: 'Paste it into "Xiaomi MiMo API key" above and save. The key stays in ~/.dsh/skywing/secrets.json on this machine, never in the repository, and is sent only to the configured speech endpoint. Re-enter it when you switch to a custom endpoint.',
      mimoStep3: 'Set the speech output to "Xiaomi MiMo (free)". Realtime voice then only transcribes and MiMo reads replies aloud. An existing dsh-voice-mode key is reused automatically.',
      consoleTitle: 'Voice console', consoleDesc: 'Live transcript, butler replies and desktop actions.', consoleEmpty: 'Nothing yet. Start a control session to see the live transcript and actions here.',
      start: 'Start voice control', stop: 'Stop voice', emergency: 'Emergency stop',
      privacy: 'Voice sends microphone audio, task results (including delegated reply summaries) and requested window labels to the voice service. The desktop model separately receives screenshots.',
      diagTitle: 'Runtime status', diagDesc: 'A live snapshot of the desktop lock, actuator and displays, refreshed every few seconds.',
      mutex: 'Desktop lock', busy: 'Busy', idle: 'Idle', running: 'Running', off: 'Inactive', on: 'Enabled', unsupported: 'Unavailable', test: 'Test connection (handshake only)',
      connecting: 'Connecting', listening: 'Listening', speaking: 'Speaking', executing: 'Executing', failure: 'Connection error', send: 'Send text', user: 'You', assistant: 'Butler', action: 'System',
      dirty: 'Save changes first', stopped: 'Emergency stop sent', retry: 'Reload',
      dockPaused: 'Paused (resume to continue)', dockExecuting: 'Controlling the desktop', dockMimo: 'MiMo speaking', dockThinking: 'Main brain working', dockEscort: 'Escort only',
      dockSpeaking: 'Speaking', dockOffline: 'Voice offline', stitchPending: 'Waiting to send… ', pause: 'Pause', resume: 'Resume', exit: 'Exit control', routeLabel: 'Route', mouthLabel: 'Speech output',
      holdHint: 'Release to send, Esc to cancel', holdActive: 'Release to send · Esc cancels', holdIdle: 'Hold to talk (or hold Ctrl)', pauseShort: 'Pause',
      btnOther: 'Skywing is running in another conversation. Stop it there before switching.', btnPaused: 'Paused · click to resume', btnActive: 'Controlling · click to pause', btnStart: 'Start Skywing control',
      errLocked: 'Skywing is running in another conversation or tab.', errNoSession: 'No conversation is open yet. Open one, then start Skywing.',
      errOpen: 'Open the control session from the session list', errOp: 'Skywing request failed. Check the connection and settings.', errMic: 'Microphone or realtime connection failed. Check permissions and credentials, then retry.', errMicEnded: 'Microphone stream ended',
      errDispatch: 'Could not send to the control session', errDispatchSession: 'Could not send to the control session. Check the session.', errVoice: 'Voice service connection error. Check the network, proxy or credentials.', reconnecting: 'Reconnecting to Skywing…',
    };
    // Rebound to the host locale in apply(). Chinese is the fallback for any missing translation.
    let t = key => zh[key];
    const kinds = ['dashscope-qwen-omni-realtime', 'gemini-live'];
    const presets = [
      ['qwen3.8-omni-flash-realtime', 'qwen3.5-omni-flash-realtime', 'qwen3.5-omni-plus-realtime', 'qwen-omni-turbo-realtime'],
      ['gemini-4-live', 'gemini-2.5-flash-native-audio-preview-09-2025', 'gemini-live-2.5-flash-preview'],
    ];
    // Host theme tokens first, dark-workbench fallbacks second. Teal is the only brand colour.
    const css = `
      .sky { --sky-teal:#14b8a6; --sky-teal-deep:#0d9488; --sky-ring:rgba(20,184,166,.2);
        --sky-fg:var(--dsw-alias-label-primary,#ededed); --sky-fg2:var(--dsw-alias-label-secondary,#b0b0b0); --sky-fg3:var(--dsw-alias-label-tertiary,#858585);
        --sky-line:var(--dsw-alias-border-l1,rgba(255,255,255,.08)); --sky-line2:var(--dsw-alias-border-l2,rgba(255,255,255,.14));
        --sky-card:var(--dsw-alias-settings-card-fill,rgba(255,255,255,.03)); --sky-field:var(--dsw-alias-bg-layer-1,rgba(255,255,255,.04));
        --sky-hover:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06));
        --sky-danger:var(--dsw-alias-state-error-primary,#e5484d); --sky-ok:var(--dsw-alias-state-success-primary,#3fb950); --sky-warn:var(--dsw-alias-state-warn-primary,#f5a524);
        display:grid; gap:16px; min-width:0; max-width:920px; color:var(--sky-fg); font-size:13px; line-height:1.55 }
      .sky *,.sky-standalone-page { box-sizing:border-box }
      .sky-standalone-page { height:100%; min-height:0; overflow:auto; padding-top:var(--dsh-frame-top-clearance,0px); scrollbar-gutter:stable }
      .sky-standalone-page > .sky { max-width:980px; margin:0 auto; padding:28px 32px; gap:18px }
      .sky :is(h2,h3,p,ol,dl,dd) { margin:0 } .sky ol { padding-left:18px; display:grid; gap:6px; color:var(--sky-fg2) }
      .sky a { color:var(--sky-teal); text-decoration:none } .sky a:hover { text-decoration:underline }
      .sky small { color:var(--sky-fg3); font-size:12px }
      .sky .row { display:flex; flex-wrap:wrap; gap:8px; align-items:center; min-width:0 }

      .sky .hero { display:flex; flex-wrap:wrap; gap:12px 14px; align-items:center }
      .sky .mark { display:grid; place-items:center; flex:none; width:36px; height:36px; border-radius:10px; color:var(--sky-teal);
        background:linear-gradient(145deg,rgba(20,184,166,.2),rgba(20,184,166,.06)); border:1px solid rgba(20,184,166,.28) }
      .sky .hero-text { flex:1 1 260px; min-width:0 } .sky h2 { font-size:17px; font-weight:650; line-height:1.3; letter-spacing:.01em }
      .sky .hero-text p { color:var(--sky-fg3); font-size:12.5px }
      .sky.standalone .mark { width:44px; height:44px; border-radius:12px } .sky.standalone h2 { font-size:21px }

      .sky .badge { display:inline-flex; align-items:center; gap:6px; height:24px; padding:0 10px; border:1px solid var(--sky-line2); border-radius:999px;
        font-size:12px; color:var(--sky-fg2); white-space:nowrap; max-width:100%; overflow:hidden; text-overflow:ellipsis }
      .sky .badge::before { content:""; flex:none; width:6px; height:6px; border-radius:50%; background:var(--sky-fg3) }
      .sky .badge[data-tone=live] { color:var(--sky-fg); border-color:rgba(20,184,166,.4); background:rgba(20,184,166,.08) }
      .sky .badge[data-tone=live]::before { background:var(--sky-teal); animation:sky-pulse 1.6s ease-in-out infinite }
      .sky .badge[data-tone=on]::before { background:var(--sky-ok) } .sky .badge[data-tone=warn]::before { background:var(--sky-warn) }
      .sky .badge[data-tone=bad] { color:var(--sky-danger); border-color:color-mix(in srgb,var(--sky-danger) 45%,transparent) } .sky .badge[data-tone=bad]::before { background:var(--sky-danger) }
      @keyframes sky-pulse { 0%,100% { box-shadow:0 0 0 0 rgba(20,184,166,.55) } 50% { box-shadow:0 0 0 5px rgba(20,184,166,0) } }
      @media (prefers-reduced-motion:reduce) { .sky .badge::before { animation:none !important } .sky * { transition:none !important } }

      .sky :is(button,select,input) { font:inherit; color:var(--sky-fg); background:var(--sky-field); border:1px solid var(--sky-line2); border-radius:8px;
        height:32px; padding:0 11px; min-width:0; max-width:100%; outline:none; transition:border-color .12s,box-shadow .12s,background .12s }
      .sky :is(select,input):hover { border-color:var(--sky-fg3) }
      .sky :is(button,select,input):focus-visible { border-color:var(--sky-teal); box-shadow:0 0 0 3px var(--sky-ring) }
      .sky input::placeholder { color:var(--sky-fg3) }
      .sky select { cursor:pointer; appearance:none; -webkit-appearance:none; padding-right:28px; background-repeat:no-repeat; background-position:right 9px center; background-size:10px 6px;
        background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%23858585' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") }
      .sky select option { background:var(--dsw-alias-bg-layer-2,#242424); color:var(--sky-fg) }
      .sky input[type=checkbox] { width:15px; height:15px; padding:0; margin:0; flex:none; accent-color:var(--sky-teal); cursor:pointer }
      .sky button { cursor:pointer; white-space:nowrap; font-weight:500 } .sky button:hover:not(:disabled) { background:var(--sky-hover); border-color:var(--sky-fg3) }
      .sky button:disabled,.sky :is(select,input):disabled { opacity:.45; cursor:default }
      .sky button.primary { background:var(--sky-teal-deep); border-color:transparent; color:#fff } .sky button.primary:hover:not(:disabled) { background:var(--sky-teal); border-color:transparent }
      .sky button.danger { background:transparent; color:var(--sky-danger); border-color:color-mix(in srgb,var(--sky-danger) 45%,transparent) }
      .sky button.danger:hover:not(:disabled) { background:var(--sky-danger); border-color:transparent; color:#fff }
      .sky button.hot { background:var(--sky-danger); border-color:transparent; color:#fff }

      .sky .history { min-width:0; max-height:480px; overflow:auto; display:grid; gap:8px; align-content:start }
      .sky .history > :is(button,div) { width:100%; min-width:0; display:grid; height:auto; padding:10px; gap:5px; text-align:left; justify-items:start; white-space:pre-wrap; overflow-wrap:anywhere; border-bottom:1px solid var(--sky-line) }
      .sky .history pre { margin:0; white-space:pre-wrap; overflow-wrap:anywhere; color:var(--sky-fg2) }
      .sky .tabs { display:inline-flex; gap:2px; padding:3px; border:1px solid var(--sky-line); border-radius:10px; background:var(--sky-card); justify-self:start; max-width:100%; overflow:auto }
      .sky .tabs button { border:0; background:transparent; color:var(--sky-fg2); height:28px; border-radius:7px; padding:0 14px }
      .sky .tabs button.active { background:var(--sky-hover); color:var(--sky-fg); box-shadow:inset 0 0 0 1px var(--sky-line2) }

      .sky .card,.sky .fields { padding:18px 20px; border:1px solid var(--sky-line); border-radius:12px; background:var(--sky-card); min-width:0 }
      .sky .fields { display:grid; gap:14px 18px; grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr)); align-items:start }
      .sky .card { display:grid; gap:14px } .sky .card > .fields { padding:0; border:0; background:none }
      .sky .head,.sky .checks,.sky .wide { grid-column:1/-1 } .sky h3 { font-size:14px; font-weight:600; line-height:1.4 } .sky .head p { color:var(--sky-fg3); font-size:12.5px }
      .sky .hinted { display:grid; gap:5px; min-width:0 }
      .sky .checks { display:flex; flex-wrap:wrap; gap:8px 22px; padding-top:2px }
      .sky label { display:grid; gap:6px; align-content:start; min-width:0; color:var(--sky-fg2); font-size:12.5px }
      .sky label.check { display:inline-flex; align-items:center; gap:8px; color:var(--sky-fg); cursor:pointer }
      .sky details.card { display:block; padding:12px 18px } .sky summary { cursor:pointer; font-weight:600; color:var(--sky-fg2); list-style-position:inside } .sky details[open] summary { margin-bottom:10px; color:var(--sky-fg) }
      .sky .notice { padding:9px 12px; border:1px solid var(--sky-line2); border-left:2px solid var(--sky-teal); border-radius:8px; background:var(--sky-card); color:var(--sky-fg2); overflow-wrap:anywhere }

      .sky .creds { display:grid; gap:12px; grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr)) }
      .sky .cred { display:grid; gap:2px; padding:12px 14px; border:1px solid var(--sky-line); border-radius:12px; background:var(--sky-card); min-width:0 }
      .sky .cred b { display:flex; align-items:center; gap:8px; font-weight:600 } .sky .cred b::before { content:""; flex:none; width:7px; height:7px; border-radius:50%; background:var(--sky-fg3); opacity:.6 }
      .sky .cred[data-on=true] b::before { background:var(--sky-ok); opacity:1; box-shadow:0 0 0 3px color-mix(in srgb,var(--sky-ok) 22%,transparent) }
      .sky .cred span { color:var(--sky-fg3); font-size:12px; padding-left:15px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }

      .sky .feed { display:grid; gap:6px; align-content:start; min-height:96px; max-height:260px; overflow:auto; padding:10px 12px; border:1px solid var(--sky-line); border-radius:10px;
        background:var(--dsw-alias-bg-base,rgba(0,0,0,.22)); font-size:12.5px; line-height:1.6 }
      .sky .feed p { display:flex; gap:10px; align-items:baseline; overflow-wrap:anywhere; white-space:pre-wrap; color:var(--sky-fg2) }
      .sky .feed i { flex:none; min-width:34px; padding:0 6px; border-radius:5px; font-style:normal; font-size:11px; text-align:center; color:var(--sky-fg3); background:var(--sky-hover) }
      .sky .feed p[data-role=user] { color:var(--sky-fg) } .sky .feed p[data-role=assistant] i { color:var(--sky-teal); background:rgba(20,184,166,.12) }
      .sky .feed .none { color:var(--sky-fg3) }
      .sky .say { display:flex; gap:8px } .sky .say input { flex:1 }

      .sky dl { display:grid; grid-template-columns:minmax(120px,max-content) 1fr; gap:0 18px }
      .sky dl > * { padding:9px 0; border-top:1px solid var(--sky-line); min-width:0; overflow-wrap:anywhere } .sky dl > :nth-child(-n+2) { border-top:0 }
      .sky dt { color:var(--sky-fg3) }

      .sky.dock { gap:6px; font-size:12px; max-width:none; padding:2px 0 }
      .sky.dock :is(button,select,input:not([type=checkbox])) { height:26px; padding:0 9px; border-radius:7px } .sky.dock select { padding-right:24px; background-position:right 7px center }
      .sky.dock .badge { height:22px } .sky.dock strong { max-width:155px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; font-weight:600 }
      .sky.dock .push { margin-left:auto } .sky.dock input[type=number] { width:74px } .sky.dock label { display:inline-flex; align-items:center; gap:6px; color:var(--sky-fg2); font-size:12px }
      .sky.dock small { flex:1 1 140px; min-width:0; overflow-wrap:anywhere }
      .sky > .sky.dock { padding:12px 14px; border:1px solid var(--sky-line); border-radius:12px; background:var(--sky-card) }
    `;
    // Wing sweeping up from the shoulder, with the reticle it steers. currentColor follows the host theme.
    function SkywingLogo({ size = 16 } = {}) {
      return h('svg', { viewBox: '0 0 16 16', width: size, height: size, fill: 'none', 'aria-hidden': 'true', focusable: 'false', style: { display: 'block', flex: 'none' } },
        h('path', { fill: 'currentColor', d: 'M1.2 12.6C1.6 7.2 6 2.8 13.8 2.2c-1 2.1-2.6 3.4-4.7 4.1l2.4.2c-1.1 1.7-2.7 2.7-4.7 3.1l1.9.4c-1.6 1.9-4.2 2.9-7.5 2.6Z' }),
        h('circle', { cx: 12.3, cy: 12.1, r: 2.2, stroke: 'currentColor', strokeWidth: 1.2 }),
        h('circle', { cx: 12.3, cy: 12.1, r: 0.7, fill: 'currentColor' }));
    }
    const originBase = () => (typeof location === 'object' && location?.origin && location.origin !== 'null' ? location.origin : '');
    async function api(path, value, signal) {
      const binary = value instanceof ArrayBuffer;
      const response = await fetch(originBase() + API + path, { method: value === undefined ? 'GET' : 'POST', signal,
        credentials: 'same-origin',
        headers: { 'content-type': binary ? 'application/octet-stream' : 'application/json' },
        body: binary ? value : JSON.stringify(value) });
      if (!response.ok) {
        const reply = await response.json().catch(() => ({}));
        // The host only returns fixed validation messages here, never upstream text or secrets.
        throw Object.assign(new Error('Request rejected'), { status: response.status,
          detail: typeof reply?.error === 'string' ? reply.error.slice(0, 120) : undefined, code: reply?.code });
      }
      return response.json();
    }
    const reason = (e, fallback) => {
      if (e?.code === 'locked_by_other') return t('errLocked');
      if (e?.code === 'session_create_unavailable') return t('errNoSession');
      if (e?.detail) return `${fallback}（${e.detail}）`;
      if (e?.code) return `${fallback}（${e.code}${e.status ? ' · HTTP ' + e.status : ''}）`;
      if (e?.status) return `${fallback}（HTTP ${e.status}）`;
      if (e?.message && e.message !== 'Request rejected') return `${fallback}（${String(e.message).slice(0, 80)}）`;
      return fallback;
    };
    // Chromium creates an AudioContext outside a user gesture as suspended; resume before every use.
    const resume = ctx => ctx && ctx.state === 'suspended' ? Promise.resolve(ctx.resume?.()).catch(() => {}) : Promise.resolve();

    // One ordered upload at a time. Bound the queue so slow connections cannot replay stale commands.
    // The AudioContext is shared for the tab lifetime so a gesture-unlocked context survives lease changes.
    function media(lease, onError, playing, ctx, canRecord) {
      const active = new Set(), controller = new AbortController();
      const queue = [];
      let playback = Promise.resolve(), epoch = 0, stream, node, source, next = 0, uploading = false, closed = false, phase = 0, sum = 0, count = 0;
      async function pump() {
        if (uploading) return;
        uploading = true;
        try {
          while (!closed && queue.length) {
            const item = queue.shift();
            await api('voice/' + item.path + lease, item.body, controller.signal);
          }
        }
        catch (err) { if (!closed) onError(err); } finally { uploading = false; }
      }
      function flush() { epoch++; playback = Promise.resolve(); playing(false); for (const n of active) n.stop(); active.clear(); next = 0; }
      function stopTracks() { stream?.getTracks().forEach(track => track.stop()); }
      return {
        flush,
        endHold(cancel) {
          phase = sum = count = 0;
          queue.push({ path: cancel ? 'clear' : 'commit', body: {} });
          void pump();
        },
        async acquire() {
          await resume(ctx);
          stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
          if (closed) { stopTracks(); return; }
          stream.getAudioTracks()[0].onended = () => onError(new Error(t('errMicEnded')));
        },
        begin() {
          source = ctx.createMediaStreamSource(stream);
          node = ctx.createScriptProcessor(4096, 1, 1);
          node.onaudioprocess = event => {
            if (closed || !canRecord()) return;
            const input = event.inputBuffer.getChannelData(0), out = [];
            for (const sample of input) {
              sum += sample; count++; phase += 16000;
              while (phase >= ctx.sampleRate) {
                out.push(Math.max(-32768, Math.min(32767, Math.round(sum / count * 32768))));
                phase -= ctx.sampleRate;
              }
              if (phase < 16000) sum = count = 0;
            }
            if (!out.length) return;
            if (queue.length >= 24) {
              const stale = queue.findIndex(item => item.path === 'audio');
              if (stale >= 0) queue.splice(stale, 1);
            }
            queue.push({ path: 'audio', body: new Int16Array(out).buffer }); void pump();
          };
          source.connect(node); node.connect(ctx.destination);
        },
        play(audio, wav = false) {
          const token = epoch;
          playback = playback.then(async () => {
            if (closed || epoch !== token) return;
            await resume(ctx);
            if (closed || epoch !== token) return;
            const bytes = Uint8Array.from(atob(audio), c => c.charCodeAt(0));
            let buffer;
            if (wav) buffer = await ctx.decodeAudioData(bytes.buffer);
            else {
              const pcm = new Int16Array(bytes.buffer);
              buffer = ctx.createBuffer(1, pcm.length, 24000);
              const samples = buffer.getChannelData(0);
              for (let i = 0; i < pcm.length; i++) samples[i] = pcm[i] / 32768;
            }
            if (closed || epoch !== token) return;
            const n = ctx.createBufferSource(); n.buffer = buffer; n.connect(ctx.destination);
            active.add(n); playing(true);
            n.onended = () => { active.delete(n); if (!closed && epoch === token && !active.size) playing(false); };
            next = Math.max(next, ctx.currentTime + .015); n.start(next); next += buffer.duration;
          }).catch(() => { if (!closed && epoch === token) playing(false); });
        },
        close() { closed = true; controller.abort(); flush(); node?.disconnect(); source?.disconnect(); stopTracks(); },
      };
    }

    const TAB_ID = window.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}-${Math.random()}`;
    const query = '?tabId=' + TAB_ID;
    const lease = lock => query + '&lease=' + lock.lockedAt;
    const owns = lock => lock.locked && lock.ownerTabId === TAB_ID;
    const options = (prefix, ids) => ids.map(id => ({ id, name: t(prefix + id) }));
    const routes = () => [{ id: 'realtime_butler', name: t('route_realtime_butler') }, { id: 'vision_stream', name: t('routeVision') },
      ...options('route_', ['conversation', 'direct_subbrain', 'escort_only'])];
    const controlModes = () => [
      { id: 'flash-borrow', name: t('borrow') }, { id: 'keep-focus', name: t('keepFocus') },
      { id: 'takeover', name: t('takeover') }, { id: 'focusless-only', name: t('focusless') },
    ];
    const targetingOptions = () => [{ id: 'terra', name: t('aimTerra') }, { id: 'direct', name: t('aimDirect') }];
    const fpsOptions = [0.5, 1, 2].map(id => ({ id, name: id + ' FPS' }));
    const optionValue = (key, value) => key === 'videoFps' ? Number(value) : value;
    // Language-neutral telemetry: rate, frames sent, last frame size and capture time.
    const visionStats = v => v.fps + ' FPS · #' + (v.framesSent ?? 0) + ' · ' + Math.round((v.lastBytes ?? 0) / 1024) + ' KB · ' + (v.lastCaptureMs ?? 0) + ' ms';
    const inputs = () => options('input_', ['toggle', 'hold']);
    const interruptions = () => options('barge_', ['auto', 'manual']);
    const mouths = () => options('mouth_', ['mimo', 'mute', 'realtime']);

    // The standalone page is a `main` panel. Leave it before the host shows a conversation.
    let layout;
    function leavePage() {
      try { if (layout?.panelInfo?.getSnapshot?.()?.activePanelId === NS) layout.selectPanel?.(null); }
      catch { /* A host without panel state has no page to leave. */ }
    }

    // Only the plugin lifetime owns the SSE stream and microphone. React views are subscribers.
    const skywingTabRuntime = (() => {
      let ctx, stream, mic, composer, audio, pending = '', connected = false;
      const opened = new Set();
      let snapshot = { lock: { locked: false }, state: 'idle', entries: [], main: 'idle' };
      const listeners = new Set();
      function update(patch) {
        snapshot = { ...snapshot, ...patch };
        for (const notify of listeners) notify(snapshot);
      }
      const service = name => ctx.get?.(name) ?? ctx[name];
      function open(id) {
        for (const name of ['uiWorkspace', 'navigation', 'workspaces']) {
          const ui = service(name);
          if (typeof ui?.openSession === 'function') { leavePage(); return ui.openSession(id); }
        }
        update({ error: t('errOpen') });
      }
      let holding, ctrlTimer, recorded = false;
      let stitchParts = [], stitchTimer = null, stitchDelay = 0, stitchSessionId = '', stitchLockedAt = 0, userSpeaking = false;
      function joinUtterances(parts) {
        let out = '';
        for (const raw of parts) {
          const seg = String(raw || '').trim();
          if (!seg) continue;
          if (!out) { out = seg; continue; }
          out += (/[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(seg) ? ' ' : '') + seg;
        }
        return out;
      }
      function clearStitch(dropSubtitle = true) {
        if (stitchTimer) { clearTimeout(stitchTimer); stitchTimer = null; }
        const had = stitchParts.length > 0;
        stitchParts = []; stitchSessionId = ''; stitchLockedAt = 0;
        if (dropSubtitle && had) update({ subtitle: '' });
      }
      function stitchWaitMs(lock, serverSilenceMs) {
        if (lock.routeMode !== 'conversation' || !lock.autoSend || lock.inputMode !== 'toggle') return 0;
        const ms = lock.silenceMs;
        if (!Number.isInteger(ms) || ms <= 0) return 0;
        // Standalone ASR reports actually observed server silence (0..800ms); cap credit at 800ms
        // so forced 60s segment cuts (or an un-restarted older backend) never fire prematurely.
        // Realtime transcripts (no serverSilenceMs) still cost ~600ms upstream.
        const upstream = Number.isInteger(serverSilenceMs) && serverSilenceMs >= 0
          ? Math.min(800, serverSilenceMs)
          : 600;
        return Math.max(0, ms - upstream);
      }
      function flushStitch() {
        if (stitchTimer) { clearTimeout(stitchTimer); stitchTimer = null; }
        const text = joinUtterances(stitchParts), sessionId = stitchSessionId, lockedAt = stitchLockedAt;
        stitchParts = []; stitchSessionId = ''; stitchLockedAt = 0;
        if (!text) return;
        update({ subtitle: '' });
        const { lock } = snapshot;
        if (!owns(lock) || lock.paused || lock.routeMode !== 'conversation' || !lock.autoSend ||
            lock.sessionId !== sessionId || lock.lockedAt !== lockedAt) return;
        void deliver({ text, sessionId, final: true }).catch(() => update({ error: t('errDispatchSession') }));
      }
      function armStitch() {
        if (stitchTimer) { clearTimeout(stitchTimer); stitchTimer = null; }
        if (!stitchParts.length || userSpeaking) return;
        stitchTimer = setTimeout(flushStitch, stitchDelay);
      }
      function queueUtterance(e) {
        const { lock } = snapshot;
        if (lock.paused || !owns(lock) || e.sessionId !== lock.sessionId || !e.final || lock.routeMode !== 'conversation') return;
        const wait = stitchWaitMs(lock, e.serverSilenceMs);
        if (wait <= 0) {
          clearStitch(false);
          void deliver(e).catch(() => update({ error: t('errDispatchSession') }));
          return;
        }
        if (stitchSessionId && (stitchSessionId !== e.sessionId || stitchLockedAt !== lock.lockedAt)) clearStitch(false);
        stitchSessionId = e.sessionId; stitchLockedAt = lock.lockedAt; stitchDelay = wait;
        const seg = String(e.text || '').trim();
        if (seg) stitchParts.push(seg);
        userSpeaking = false;
        update({ subtitle: t('stitchPending') + joinUtterances(stitchParts) });
        armStitch();
      }
      function closeMic() {
        clearStitch(false); userSpeaking = false;
        clearTimeout(ctrlTimer); ctrlTimer = undefined;
        holding = undefined;
        if (snapshot.holding) update({ holding: false });
        const old = mic; mic = undefined; old?.close();
      }
      function canRecord() {
        const { lock, playing } = snapshot;
        if (lock.paused || !owns(lock)) return false;
        if (lock.inputMode !== 'hold') return !(playing && lock.bargeInMode === 'manual');
        // Holding is itself the manual interruption: a late audio chunk from the reply the user
        // just cut off must not silence the microphone mid-hold.
        if (!holding) return false;
        recorded = true;
        return true;
      }
      function beginHold(source) {
        const { lock } = snapshot;
        if (!mic || holding || !owns(lock) || lock.paused || lock.inputMode !== 'hold' || lock.routeMode === 'escort_only') return;
        unlockAudio();
        // Pressing to talk is an explicit interruption in both barge-in modes. Without this flush a
        // manual-mode user could not speak until playback ended.
        mic.flush();
        holding = source; recorded = false;
        update({ holding: true });
      }
      function endHold(source, cancel = false) {
        if (!holding || holding !== source) return;
        holding = undefined;
        update({ holding: false });
        mic?.endHold(cancel || !recorded);
      }
      function cancelKey() {
        clearTimeout(ctrlTimer); ctrlTimer = undefined;
        endHold('ctrl', true);
      }
      function cancelHold() { cancelKey(); endHold('pointer', true); }
      function keyDown(e) {
        if (e.key === 'Escape') return cancelHold();
        if (e.key !== 'Control' || e.altKey || e.metaKey || e.shiftKey) return cancelKey();
        if (e.repeat || ctrlTimer || snapshot.lock.inputMode !== 'hold' || !owns(snapshot.lock) || snapshot.lock.paused) return;
        ctrlTimer = setTimeout(() => { ctrlTimer = undefined; beginHold('ctrl'); }, 200);
      }
      function keyUp(e) {
        if (e.key !== 'Control') return;
        clearTimeout(ctrlTimer); ctrlTimer = undefined;
        endHold('ctrl');
      }
      function failed(e) { update({ error: reason(e, t('errOp')) }); }
      function sound() {
        if (!audio || audio.state === 'closed') audio = new AudioContext();
        return audio;
      }
      // Call synchronously from a click so the context is created or resumed inside the user gesture.
      function unlockAudio() { try { void resume(sound()); } catch { /* No Web Audio: playback stays silent. */ } }
      function ready(ms = 2000) {
        if (connected || !stream) return Promise.resolve(connected);
        return new Promise(done => {
          const finish = ok => { clearTimeout(timer); opened.delete(finish); done(ok); };
          const timer = setTimeout(finish, ms, false);
          opened.add(finish);
        });
      }
      function stop(emergency = false) {
        const { lock } = snapshot;
        closeMic();
        return api(emergency ? 'emergency-stop' : 'lock/release' + lease(lock), {}).catch(failed);
      }
      async function togglePause() {
        const { lock } = snapshot;
        if (lock.paused) { unlockAudio(); ensureStream(); } else closeMic();
        try {
          const result = await api((lock.paused ? 'lock/resume' : 'lock/pause') + lease(lock), {});
          if (snapshot.lock === lock && result.lock) bind(result.lock);
        } catch (e) {
          if (lock.paused && e?.code === 'locked_by_other' && lock.sessionId) {
            return start(lock.sessionId, lock.sessionTitle);
          }
          failed(e);
          // A failed pause must not leave an active lease deaf: reopen the microphone we closed.
          const now = snapshot.lock;
          if (!lock.paused && now === lock && owns(now) && !now.paused && !mic) void listen(now);
        }
      }
      async function listen(lock) {
        let m;
        const fail = e => {
          if (mic !== m) return;
          closeMic();
          // Keep a specific upstream voice error already shown instead of clobbering it with a racing 400.
          if (!(snapshot.state === 'error' && snapshot.error && e?.detail === 'Voice session not ready')) {
            update({ error: reason(e, t('errMic')) });
          }
          // Best-effort teardown: a 409 here must never replace the real failure shown above.
          void api('voice/stop' + lease(lock), {}).catch(() => {});
        };
        try {
          m = mic = media(lease(lock), fail, playing => update({ playing }), sound(), canRecord);
          if (lock.routeMode === 'escort_only') return;
          await m.acquire();
          if (m !== mic) return;
          await api('voice/start' + lease(lock), {});
          if (m === mic) m.begin();
        } catch (e) { fail(e); }
      }
      function bind(lock) {
        const prev = snapshot.lock;
        const mouth = prev.speechOutputMode !== lock.speechOutputMode;
        const changed = ['inputMode', 'bargeInMode', 'silenceMs'].some(k => prev[k] !== lock[k]) ||
          prev.paused !== lock.paused || prev.ownerTabId !== lock.ownerTabId || prev.lockedAt !== lock.lockedAt || prev.routeMode !== lock.routeMode || mouth;
        // Escort mode has no microphone or Realtime session: switching MiMo and mute only drops queued audio.
        const keep = mic && !lock.paused && owns(lock) && lock.routeMode === 'escort_only' && prev.lockedAt === lock.lockedAt && prev.routeMode === lock.routeMode;
        if (changed && !keep) closeMic();
        else if (mouth) mic?.flush();
        if (changed || lock.paused || !lock.locked || !lock.autoSend) { clearStitch(false); userSpeaking = false; }
        if (lock.paused || prev.lockedAt !== lock.lockedAt) pending = '';
        update({ lock, ...(changed && { autopilot: null, background: false, main: 'idle', playing: false, error: '', entries: [], subtitle: '' }) });
        if (!lock.paused && owns(lock) && ((changed && !keep) || !mic)) void listen(lock);
      }
      async function deliver({ text, sessionId, final }) {
        const { lock } = snapshot;
        if (lock.paused || !owns(lock) || sessionId !== lock.sessionId || !final || lock.routeMode !== 'conversation') return;
        const view = composer?.sessionId === sessionId ? composer : null;
        const actions = view?.inputActions;
        if (!lock.autoSend) {
          if (actions?.setDraft) {
            // Track the draft locally: React has not re-rendered between two quick utterances.
            view.draft = [view.draft, text].filter(Boolean).join('\n');
            actions.setDraft(view.draft);
          } else pending = [pending, text].filter(Boolean).join('\n');
          return;
        }
        // 1. The session binding works whichever conversation is visible and never touches the composer draft.
        // DSH 0.1.7+ requires an explicit mode ("steer" or "queue"); undefined fails Typert wire validation.
        try {
          const session = service('sessions')?.binding?.(sessionId)?.session;
          if (typeof session?.prompt === 'function') {
            const res = await session.prompt([{ type: 'text', text }], view?.running || session.running ? 'steer' : 'queue');
            if (!(res && res.ok === false)) return;
          }
        } catch { /* Fall through to composer submit or host sessionController.prompt. */ }
        // 2. The visible composer, only when it holds no manual draft. Let React commit before submitting.
        if (actions?.setDraft && actions.submit && !view.running && !view.draft) {
          actions.setDraft(text);
          view.draft = text;
          await new Promise(done => setTimeout(done, 0));
          if (snapshot.lock !== lock) return;
          if (await actions.submit() !== false) { if (composer === view) view.draft = ''; return; }
        }
        // 3. The host route.
        if (lock === snapshot.lock) await api('session/dispatch' + lease(lock), { sessionId, tabId: TAB_ID, text });
      }
      function receive(type, e) {
        if (type === 'lock') return bind(e);
        if (type === 'main_brain_dispatch') {
          const { lock } = snapshot;
          if (!owns(lock) || lock.paused || !['realtime_butler', 'vision_stream'].includes(lock.routeMode) || lock.lockedAt !== e.lockedAt || lock.sessionId !== e.sessionId) return;
          void (async () => {
            const session = service('sessions')?.binding?.(lock.sessionId)?.session;
            if (typeof session?.prompt !== 'function') throw new Error(t('errDispatch'));
            const result = await session.prompt([{ type: 'text', text: e.request }], 'queue');
            if (result?.ok === false) throw new Error(t('errDispatch'));
          })().catch(failed);
          return;
        }
        if (type === 'actuator') return update({ actuator: e });
        if (type === 'autopilot') update({ autopilot: e });
        if (type === 'vision') update({ vision: e });
        if (type === 'desktop') update({ running: e.running });
        if (type === 'action' && typeof e.text === 'string') {
          const prefix = ['voiceError', 'voiceNotice'].find(key => e.text.startsWith(zh[key]));
          if (prefix) e = { ...e, text: t(prefix) + e.text.slice(zh[prefix].length) };
        }
        if (type === 'state') {
          update({ state: e.state });
          if (e.state === 'error' || e.state === 'idle') { clearStitch(false); userSpeaking = false; }
          if (e.state === 'error') {
            closeMic();
            const last = snapshot.entries.at(-1);
            const detail = last?.type === 'action' && typeof last.text === 'string' && last.text.startsWith(t('voiceError')) ? last.text : '';
            update({ error: detail || t('errVoice') });
          }
        }
        if (type === 'main_brain_bg') update({ background: e.state === 'running' });
        if (type === 'main_turn') update({ main: e.state });
        if (type === 'speech_state') {
          userSpeaking = !!e.active;
          if (userSpeaking) { if (stitchTimer) { clearTimeout(stitchTimer); stitchTimer = null; } }
          else if (stitchParts.length) armStitch();
          return;
        }
        if (type === 'barge_in') {
          mic?.flush(); update({ main: 'idle' });
          if (e?.stop) { clearStitch(true); userSpeaking = false; }
          else if (stitchParts.length) { userSpeaking = true; if (stitchTimer) { clearTimeout(stitchTimer); stitchTimer = null; } }
        }
        if (type === 'utterance') { queueUtterance(e); return; }
        if (type === 'transcript' && e.role === 'user' && e.final === false && stitchParts.length) {
          userSpeaking = true;
          if (stitchTimer) { clearTimeout(stitchTimer); stitchTimer = null; }
        }
        if (type === 'audio_delta' && snapshot.lock.speechOutputMode === 'realtime') mic?.play(e.audio);
        if (type === 'tts_audio' && snapshot.lock.speechOutputMode === 'mimo') {
          mic?.play(e.data, true); update({ subtitle: e.caption });
        }
        if (e.text) {
          if (e.role === 'assistant' && snapshot.lock.routeMode === 'conversation' && snapshot.lock.speechOutputMode !== 'realtime') return;
          const entries = snapshot.entries.slice(-199), last = entries.at(-1);
          if (last?.role === 'assistant' && e.role === 'assistant') entries[entries.length - 1] = { ...e, text: (last.text + e.text).slice(-2000) };
          else if (last?.role === 'user' && last.final === false && e.role === 'user') entries[entries.length - 1] = e;
          else entries.push(e);
          const subtitle = stitchParts.length
            ? t('stitchPending') + joinUtterances([...stitchParts, ...(e.role === 'user' && e.final === false ? [e.text] : [])])
            : entries.at(-1).text;
          update({ entries, subtitle });
        }
      }
      function ensureStream() {
        if (typeof EventSource === 'undefined') return;
        if (stream && stream.readyState !== 2) return;
        if (stream) { try { stream.close(); } catch {} stream = undefined; }
        stream = new EventSource(originBase() + API + 'events' + query, { withCredentials: true });
        stream.onopen = () => { connected = true; update({ error: '' }); for (const finish of [...opened]) finish(true); };
        stream.onerror = () => { connected = false; if (snapshot.lock.locked) update({ error: t('reconnecting') }); };
        for (const type of ['lock', 'state', 'desktop', 'actuator', 'vision', 'autopilot', 'transcript', 'utterance', 'audio_delta', 'barge_in', 'speech_state', 'action', 'main_turn', 'main_brain_bg', 'main_brain_dispatch', 'tts_audio']) {
          stream.addEventListener(type, event => receive(type, JSON.parse(event.data)));
        }
      }
      async function start(sessionId, sessionTitle) {
        unlockAudio();
        ensureStream();
        update({ error: '' });
        // Wait briefly for SSE when connecting, but never block lock/acquire if SSE is still handshaking.
        await ready(600);
        try {
          const result = await api(sessionId ? 'lock/acquire' : 'lock/create-and-acquire', { tabId: TAB_ID, sessionId, sessionTitle });
          if (result?.lock) bind(result.lock);
          if (!sessionId && result?.sessionId) await open(result.sessionId);
        } catch (e) { failed(e); }
      }
      return {
        init(context) {
          ctx = context;
          // Captured element blur (e.g. focusing the hold button) is not a lost window.
          // Ctrl+wheel (zoom) and Ctrl+click are shortcuts, never a hold-to-talk turn.
          const shortcut = e => { if (e?.ctrlKey && (ctrlTimer || holding === 'ctrl')) cancelKey(); };
          const keys = { keydown: keyDown, keyup: keyUp, wheel: shortcut, pointerdown: shortcut,
            blur: e => { if (e.target === window) cancelHold(); } };
          for (const [name, handler] of Object.entries(keys)) window.addEventListener?.(name, handler, true);
          ensureStream();
          return () => {
            for (const [name, handler] of Object.entries(keys)) window.removeEventListener?.(name, handler, true);
            connected = false; stream?.close(); stream = undefined; closeMic();
            for (const finish of [...opened]) finish(false);
            const old = audio; audio = undefined; void Promise.resolve(old?.close?.()).catch(() => {});
          };
        },
        read: () => snapshot,
        subscribe(fn) { listeners.add(fn); fn(snapshot); return () => listeners.delete(fn); },
        view(value) {
          composer = value;
          if (pending && value.sessionId === snapshot.lock.sessionId && value.inputActions?.setDraft) {
            const text = pending; pending = '';
            value.inputActions.setDraft([value.draft, text].filter(Boolean).join('\n'));
          }
          return () => { if (composer === value) composer = undefined; };
        },
        start, open, togglePause, beginHold, endHold, release: () => stop(), emergency: () => stop(true),
        stopPilot: () => api('autopilot/stop' + lease(snapshot.lock), {}).catch(failed),
        mode: fallbackMode => api('config' + lease(snapshot.lock), { actuator: { fallbackMode } }).catch(failed),
        options: patch => { unlockAudio(); return api('lock/options' + lease(snapshot.lock), patch).catch(failed); },
      };
    })();
    function useRuntime() {
      const [value, set] = useState(skywingTabRuntime.read);
      useEffect(() => skywingTabRuntime.subscribe(set), []);
      return value;
    }
    const logTypes = { '': 'logAll', transcript: 'logTranscript', action: 'logAction', thought: 'logThought',
      autopilot: 'logAutopilot', main_brain: 'logMain', system: 'logSystem' };
    function History({ t }) {
      const [filter, setFilter] = useState({}), [results, setResults] = useState(), [session, setSession] = useState();
      const [notice, setNotice] = useState('');
      const request = useRef(0);
      async function fetchLog(path, accept) {
        const turn = ++request.current;
        setNotice(t('loading'));
        try {
          const result = await api(path);
          if (turn !== request.current) return;
          accept(result);
          setNotice('');
        } catch (e) { if (turn === request.current) setNotice(reason(e, t('error'))); }
      }
      // Drop blank filters so the server lists sessions instead of searching for whitespace.
      const clean = query => Object.fromEntries(Object.entries(query || {}).map(([key, value]) => [key, String(value ?? '').trim()]).filter(([, value]) => value));
      const search = (query, limit = 100) => fetchLog('logs?' + new URLSearchParams({ ...clean(query), limit }), data => {
        setResults({ ...data, query }); setSession(undefined);
      });
      useEffect(() => { search({}); return () => { request.current++; }; }, []);
      const open = (id, offset = 0) => fetchLog('logs/read?' + new URLSearchParams({ id, offset }), data => {
        // Functional update: a page extends the session shown now, never a stale render's copy, and a
        // late page for a session the user already left is dropped instead of replacing the view.
        setSession(prev => !offset ? data : prev?.id === data.id ? { ...data, entries: [...prev.entries, ...data.entries] } : prev);
      });
      const download = () => fetchLog('logs/read?' + new URLSearchParams({ id: session.id, format: 'md' }), data => {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([data.markdown], { type: 'text/markdown;charset=utf-8' }));
        link.download = data.id + '.md';
        try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(link.href), 1000); }
      });
      const control = key => ({ value: filter[key] || '', onChange: e => setFilter({ ...filter, [key]: e.target.value }) });
      const field = (key, label, type) => h('label', null, t(label), h('input', { type, ...control(key) }));
      const button = (key, onClick) => h('button', { type: 'button', onClick }, t(key));
      const rows = results?.matches || results?.sessions || [];
      const renderEntry = (entry, match) => h(match ? 'button' : 'div', match
        ? { key: match.logId + ':' + entry.seq, type: 'button', onClick: () => open(match.logId) } : { key: entry.seq },
        h('small', null, entry.at, match && ' · ' + (match.sessionTitle || match.sessionId)),
        h('span', { className: 'badge' }, t(logTypes[entry.kind] || 'logSystem')),
        h('strong', null, entry.role ? t(entry.role) : entry.title), entry.text,
        entry.detail && h('pre', null, JSON.stringify(entry.detail, null, 2)));
      return h('article', { className: 'card' },
        h('form', { className: 'fields', onSubmit: e => { e.preventDefault(); search(filter); } },
          field('q', 'logKeyword', 'search'),
          h('label', null, t('logFilter'), h('select', control('kind'), ...Object.entries(logTypes).map(([value, key]) => h('option', { key, value }, t(key))))),
          field('from', 'logFrom', 'date'), field('to', 'logTo', 'date'),
          h('div', { className: 'row' }, h('button', { type: 'submit', className: 'primary' }, t('logSearch')),
            button('logClear', () => { setFilter({}); search({}); }))),
        notice && h('p', { role: 'status' }, notice),
        session ? h('div', { className: 'card' },
          h('h3', null, session.meta.sessionTitle || session.meta.sessionId),
          h('div', { className: 'row' }, button('logBack', () => { request.current++; setNotice(''); setSession(undefined); }), button('logExport', download)),
          h('div', { className: 'history', key: session.id }, session.entries.map(entry => renderEntry(entry))),
          session.total > session.entries.length && button('logMore', () => open(session.id, session.entries.length)))
          : results && h('div', { className: 'card' },
            h('h3', null, t(results.matches ? 'logMatches' : 'logSessions'), ' · ', results.total),
            h('div', { className: 'history' }, rows.length ? rows.map(row => row.entry ? renderEntry(row.entry, row)
              : h('button', { key: row.id, type: 'button', onClick: () => open(row.id) }, h('strong', null, row.sessionTitle || row.sessionId),
                h('small', null, row.startedAt, ' · ', row.count, ' ', t('logCount')))) : t('logNone')),
            results.total > rows.length && button('logMore', () => search(results.query, rows.length + 100))));
    }
    // Shared by the settings section, the plugin card and the standalone sidebar page.
    function Panel({ t, standalone = false }) {
      const [tab, setTab] = useState('desktop'), [data, setData] = useState(), [patch, setPatch] = useState({});
      const [secrets, setSecrets] = useState({ dashscope: '', gemini: '', mimo: '' }), [notice, notify] = useState(''), [status, setStatus] = useState({});
      const { state, entries, lock, error, actuator } = useRuntime();
      const [utterance, setUtterance] = useState('');
      const feed = useRef();
      const dirty = Object.values(secrets).some(Boolean) || !!Object.keys(patch).length;
      const failed = e => notify(reason(e, t('error')));
      const load = () => api('config').then(setData).catch(failed);
      useEffect(() => {
        load();
        let gone = false;
        // A failed poll keeps the last snapshot: only a user action should raise a notice.
        const refresh = () => api('status').then(s => { if (!gone) setStatus(s); }).catch(() => {});
        refresh();
        const timer = setInterval(refresh, 3500);
        return () => { gone = true; clearInterval(timer); };
      }, []);
      useEffect(() => { if (feed.current) feed.current.scrollTop = feed.current.scrollHeight; }, [entries, tab]);
      const button = (text, onClick, className = '', disabled = false) => h('button', { type: 'button', className, disabled, onClick }, text);
      const head = (title, desc) => h('header', { className: 'head' }, h('h3', null, t(title)), desc && h('p', null, t(desc)));
      const root = 'sky' + (standalone ? ' standalone' : '');
      const hero = actions => h('header', { className: 'hero' },
        h('span', { className: 'mark' }, h(SkywingLogo, { size: standalone ? 24 : 20 })),
        h('div', { className: 'hero-text' }, h('h2', null, t('nav')), h('p', null, t('tagline'))), actions);
      if (!data) return h('section', { className: root }, h('style', null, css), hero(),
        h('p', { className: 'notice', role: 'status' }, notice || t('loading'), ' ', notice && button(t('retry'), load)));
      const value = (group, key) => patch[group]?.[key] ?? (group === 'actuator' ? actuator?.[key] : undefined) ?? data.config[group]?.[key] ?? '';
      const dual = value('actuator', 'kind') === 'dual-monitor';
      const screens = (data.monitors ?? []).map(({ id, primary, bounds }) => ({
        id, name: id + ' · ' + t(primary ? 'primaryMonitor' : 'secondaryMonitor') + ' · ' + bounds.width + '×' + bounds.height,
      }));
      const modes = [{ id: 'deskdive', name: t('singleMode') }, { id: 'dual-monitor', name: t('dualMode') }];
      const gemini = value('voice', 'kind') === kinds[1];
      const dsCred = data.voiceCredentials?.dashscope ?? (data.config.voice.kind === kinds[0] ? data.voiceCredentialStatus : {});
      const gmCred = data.voiceCredentials?.gemini ?? (data.config.voice.kind === kinds[1] ? data.voiceCredentialStatus : {});
      const cred = gemini ? gmCred : dsCred;
      function change(group, key, val) {
        notify('');
        setPatch(prev => ({ ...prev, [group]: { ...prev[group], [key]: val,
          ...(key === 'routeMode' && { speechOutputMode: val === 'conversation' ? 'mimo' : val === 'escort_only' ? 'mute' : 'realtime' }),
          ...(group === 'voice' && key === 'kind' && { model: presets[kinds.indexOf(val)][0] }), ...(key === 'provider' && { model: data.models[val]?.[0]?.id ?? '' }) } }));
      }
      function field(label, group, key, choices, custom = false, attrs = {}) {
        const current = value(group, key), update = e => change(group, key, optionValue(key, e.target.value));
        const rows = choices?.map(x => typeof x === 'string' ? { id: x } : x);
        return h('label', null, t(label), rows && h('select', { value: rows.some(x => x.id === current) ? current : '', onChange: update },
          custom && h('option', { value: '' }, t('custom')), ...rows.map(x => h('option', { key: x.id, value: x.id }, x.name || x.id))),
          // A custom ID gets its own input only while the list has no entry for it.
          (!rows || (custom && !rows.some(x => x.id === current))) && h('input', { value: current, onChange: update, placeholder: custom ? t('custom') : '', ...attrs }));
      }
      const toggle = (label, group, key) => h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: value(group, key), onChange: e => change(group, key, e.target.checked) }), t(label));
      const number = (label, key, max) => field(label, 'subBrain', key, null, false, { type: 'number', min: 1, max, onChange: e => change('subBrain', key, Number(e.target.value)) });
      const secret = (label, name, placeholder) => h('label', null, label, h('input', { type: 'password', autoComplete: 'new-password', value: secrets[name], placeholder,
        onChange: e => setSecrets(prev => ({ ...prev, [name]: e.target.value })) }));
      const reset = () => { setPatch({}); setSecrets({ dashscope: '', gemini: '', mimo: '' }); notify(''); };
      const save = async () => {
        try {
          const body = { config: patch, ...(patch.actuator && lock.locked && { tabId: TAB_ID }) };
          if (secrets.dashscope.trim()) body.dashscopeApiKey = secrets.dashscope.trim();
          if (secrets.gemini.trim()) body.geminiApiKey = secrets.gemini.trim();
          if (secrets.mimo.trim()) body.mimoApiKey = secrets.mimo.trim();
          const result = await api('config', body);
          setData({ ...data, ...result }); reset(); notify(t('saved'));
        } catch (e) { failed(e); }
      };
      const live = state === 'listening' || state === 'executing' || state === 'speaking';
      const badge = h('span', { className: 'badge', 'data-tone': state === 'error' ? 'bad' : live ? 'live' : state === 'connecting' ? 'warn' : undefined }, t(state === 'error' ? 'failure' : state));
      const binding = h('span', { className: 'badge', 'data-tone': lock.locked ? (lock.paused ? 'warn' : 'on') : undefined, title: lock.locked ? lock.sessionId : undefined },
        lock.locked ? t('locked') + ' · ' + (lock.sessionTitle || lock.sessionId) : t('unlocked'));
      const credential = (name, status, detail) => h('div', { className: 'cred', 'data-on': String(!!status?.configured) }, h('b', null, name),
        h('span', null, status?.configured ? detail ?? `${t('configured')} · ${status.source}` : t('notConfigured')));
      const controls = h('div', { className: 'row' }, button(t('save'), save, 'primary', !dirty), button(t('discard'), reset, '', !dirty), dirty && h('small', null, t('dirty')));
      const speak = () => api('voice/text' + lease(lock), { text: utterance }).then(() => setUtterance('')).catch(failed);
      const mute = !utterance || !owns(lock) || lock.paused || !['direct_subbrain', 'realtime_butler', 'vision_stream'].includes(lock.routeMode) || state === 'idle';
      const fact = (name, ...detail) => [h('dt', { key: name + 'k' }, name === 'UIA' ? name : t(name)), h('dd', { key: name + 'v' }, ...detail)];
      return h('section', { className: root }, h('style', null, css),
        hero(h('div', { className: 'row' }, badge, binding,
          lock.locked ? button(t('backToSession'), () => skywingTabRuntime.open(lock.sessionId))
            : button(t('newSession'), () => skywingTabRuntime.start(), 'primary', dirty),
          button(t('stopRelease'), skywingTabRuntime.emergency, 'danger'))),
        h('nav', { className: 'tabs', role: 'tablist' }, ...['desktop', 'voice', ...(data.config.recorder ? ['logs'] : []), 'status'].map(id =>
          h('button', { key: id, type: 'button', role: 'tab', 'aria-selected': tab === id, className: tab === id ? 'active' : '', onClick: () => setTab(id) }, t(id)))),
        (error || notice) && h('p', { className: 'notice', role: 'status' }, error || notice),
        h('details', { className: 'card' }, h('summary', null, t('help')), h('ol', null, ...[1, 2, 3, 4].map(n => h('li', { key: n }, t('help' + n))))),
        tab === 'desktop' && h('article', { className: 'fields brain' }, head('brainTitle', 'brainDesc'),
          field('provider', 'subBrain', 'provider', data.providers, true), field('model', 'subBrain', 'model', data.models[value('subBrain', 'provider')] ?? [], true),
          field('effort', 'subBrain', 'reasoningEffort', ['none', 'low', 'medium', 'high']), field('safety', 'safety', 'mode', ['tiered', 'step-confirm', 'unrestricted']),
          number('batch', 'maxBatchActions', 10), number('steps', 'defaultMaxSteps', 50)),
        tab === 'desktop' && data.config.mainBrain && h('article', { className: 'fields mainBrainCard' }, head('mainBrainCard', 'mainBrainDesc'),
          field('mainWorkspace', 'mainBrain', 'workspaceId', [{ id: '', name: t('firstWorkspace') },
            ...(data.workspaces ?? []).map(({ id, name, path }) => ({ id, name: path && name !== path ? name + ' · ' + path : name || path || id }))]),
          field('mainFolder', 'mainBrain', 'cwd', null, false, { placeholder: t('folderHint') }),
          field('mainProvider', 'mainBrain', 'provider', [{ id: '', name: t('keepModel') }, ...(data.providers ?? [])]),
          field('mainModel', 'mainBrain', 'model', value('mainBrain', 'provider') ? (data.models[value('mainBrain', 'provider')] ?? []) : [{ id: '', name: t('keepModel') }], !!value('mainBrain', 'provider')),
          field('mainEffort', 'mainBrain', 'reasoningEffort', [{ id: '', name: t('keepEffort') }, 'none', 'low', 'medium', 'high', 'xhigh']),
          field('mainTimeout', 'mainBrain', 'timeoutSec', null, false, { type: 'number', min: 10, max: 1800,
            onChange: e => change('mainBrain', 'timeoutSec', Number(e.target.value)) }),
          h('div', { className: 'checks' }, toggle('mainAsync', 'mainBrain', 'asyncDispatch'))),
        tab === 'desktop' && h('article', { className: 'fields' }, head('actuatorTitle', 'actuatorDesc'),
          field('actuatorMode', 'actuator', 'kind', modes),
          field('monitor', 'actuator', 'defaultMonitorId', [{ id: '', name: t('autoMonitor') },
            ...(screens.length ? screens : ['\\\\.\\DISPLAY1', '\\\\.\\DISPLAY2'])]),
          dual && field('fallback', 'actuator', 'fallbackMode', controlModes()),
          !dual && field('path', 'actuator', 'binaryPath'),
          h('div', { className: 'checks' }, toggle('uia', 'uia', 'enabled'),
            dual && toggle('virtualCursor', 'actuator', 'virtualCursor'), dual && toggle('pauseOnCursorEnter', 'actuator', 'pauseOnCursorEnter'))),
        tab === 'voice' && h('div', { className: 'creds' },
          credential(t('credDashscope'), dsCred), credential(t('credGemini'), gmCred),
          credential(t('credMimo'), data.mimoCredential, data.mimoCredential?.source === 'voice-mode' ? t('reused') : undefined)),
        tab === 'voice' && h('article', { className: 'fields voice' }, head('voiceTitle', 'voiceDesc'),
          field('routeMode', 'voice', 'routeMode', routes()), field('speechOutputMode', 'voice', 'speechOutputMode', mouths()),
          field('visionTargeting', 'voice', 'visionTargeting', targetingOptions()),
          h('div', { className: 'hinted' }, field('autopilotMaxSteps', 'voice', 'autopilotMaxSteps', null, false, { type: 'number', min: 0, max: 10000, step: 1,
            onChange: e => change('voice', 'autopilotMaxSteps', Number(e.target.value)) }), h('small', null, t('autopilotMaxStepsHint'))),
          h('div', { className: 'hinted' }, field('videoFps', 'voice', 'videoFps', fpsOptions), h('small', null, t('visionHint'))),
          field('kind', 'voice', 'kind', [{ id: kinds[0], name: 'DashScope · Qwen Omni / ASR' }, { id: kinds[1], name: 'Gemini Live' }]),
          field('model', 'voice', 'model', presets[Number(gemini)], true),
          !gemini && h('div', { className: 'hinted' }, field('asrModel', 'voice', 'asrModel',
            ['paraformer-realtime-v2', 'fun-asr-realtime', 'gummy-realtime-v1'], true), h('small', null, t('asrHint'))),
          gemini ? field('proxy', 'voice', 'proxyUrl', null, false, { placeholder: 'http://127.0.0.1:18002' }) : field('region', 'voice', 'region', ['beijing', 'singapore']),
          !gemini && field('workspace', 'voice', 'workspaceId', null, false, { type: 'password', autoComplete: 'new-password', placeholder: t(dsCred?.workspaceIdConfigured ? 'detected' : 'empty') }),
          !gemini && field('speaker', 'voice', 'voice', ['Tina', 'Cherry', 'Ethan']),
          field('inputMode', 'voice', 'inputMode', inputs()), field('bargeInMode', 'voice', 'bargeInMode', interruptions()),
          h('div', { className: 'hinted' }, field('silenceMs', 'voice', 'silenceMs', null, false, { type: 'number', min: 500, max: 5000, step: 1,
            onChange: e => change('voice', 'silenceMs', Number(e.target.value)) }), h('small', null, t('silenceHint'))),
          secret(t(gemini ? 'keyGemini' : 'keyDashscope'), gemini ? 'gemini' : 'dashscope', cred?.configured ? `${t('detected')} · ${cred.source}` : t('empty')),
          h('div', { className: 'checks' }, toggle('autoSend', 'voice', 'autoSend'), value('voice', 'routeMode') !== 'vision_stream' && toggle('audioOnly', 'voice', 'audioOnly'))),
        tab === 'voice' && h('article', { className: 'card' }, head('mimoTitle', 'mimoDesc'),
          h('div', { className: 'fields' }, secret(t('mimoKey'), 'mimo', t('mimoKeyHint')),
            field('mimoVoice', 'voice', 'mimoVoice', null, false, { placeholder: data.mimoCredential?.voice || 'mimo_default' }),
            field('mimoBaseUrl', 'voice', 'mimoBaseUrl', null, false, { placeholder: 'https://api.xiaomimimo.com/v1' }),
            field('mimoModel', 'voice', 'mimoModel', null, false, { placeholder: 'mimo-v2.5-tts' })),
          h('ol', null,
            h('li', null, h('a', { href: 'https://platform.xiaomimimo.com', target: '_blank', rel: 'noreferrer' }, t('mimoPlatform')), ' · ', t('mimoStep1')),
            h('li', null, t('mimoStep2')), h('li', null, t('mimoStep3')))),
        tab === 'logs' && h('article', { className: 'fields' }, head('logs', 'logHint'),
          toggle('logSave', 'recorder', 'enabled'), field('logDir', 'recorder', 'dir', null, false, { placeholder: data.recorderDir })),
        tab !== 'status' && controls,
        tab === 'logs' && h(History, { t, key: data.recorderDir }),
        tab === 'voice' && h('small', null, t('privacy')),
        tab === 'voice' && lock.locked && h(Dock, {}),
        tab === 'voice' && h('article', { className: 'card' }, head('consoleTitle', 'consoleDesc'),
          h('div', { className: 'feed', ref: feed, role: 'log' }, entries.length
            ? entries.map((e, i) => h('p', { key: i, 'data-role': e.role || 'action' }, h('i', null, t(e.role || 'action')), e.text))
            : h('p', { className: 'none' }, t('consoleEmpty'))),
          h('div', { className: 'say' }, h('input', { value: utterance, onChange: e => setUtterance(e.target.value), placeholder: t('send'),
            onKeyDown: e => { if (e.key === 'Enter' && !mute) speak(); } }), button(t('send'), speak, '', mute))),
        tab === 'status' && h('article', { className: 'card' }, head('diagTitle', 'diagDesc'),
          h('dl', null,
            ...fact('mutex', t(status.mutex?.locked ? 'busy' : 'idle')),
            ...fact('actuatorMode', t(status.actuator?.kind === 'dual-monitor' ? 'dualMode' : 'singleMode'), ' · ', t(status.actuator?.running ? 'running' : 'off')),
            ...fact('screens', screens.map(s => s.name).join(' / ') || t('empty')),
            ...fact('cursorPause', t(status.actuator?.pausedByCursor ? 'cursorInside' : 'cursorOutside')),
            ...fact('visionLive', !status.vision?.active ? t('off') : status.vision.pausedByCursor ? t('visionPaused') : visionStats(status.vision)),
            ...fact('UIA', t(!status.uia?.supported ? 'unsupported' : status.uia.enabled ? 'on' : 'off'))),
          h('div', { className: 'row' }, button(t('test'), () => api('voice/test' + query, {}).then(() => notify('HTTP 101 · Switching Protocols')).catch(failed), 'primary', dirty),
            dirty && h('small', null, t('dirty')))));
    }
    // Composer button: one control, quiet until it owns the lock, muted when another conversation does.
    function Button({ sessionId, useSession, useInput, inputActions }) {
      const { lock, error } = useRuntime();
      const active = owns(lock) && sessionId === lock.sessionId;
      const disabled = lock.locked && !active;
      const running = typeof useSession === 'function' && useSession(s => s?.running ?? false);
      const title = typeof useSession === 'function' ? useSession(s => s?.title) : undefined;
      const draft = typeof useInput === 'function' ? useInput(s => s?.draft ?? '') : '';
      useEffect(() => active ? skywingTabRuntime.view({ sessionId, inputActions, running, draft }) : undefined,
        [active, sessionId, inputActions, running, draft]);
      const label = disabled ? t('btnOther') : active ? (lock.paused ? t('btnPaused') : t('btnActive')) : t('btnStart');
      const lit = active && !lock.paused;
      // The label stays the first child; row-reverse puts the mark in front of it.
      const style = { display: 'inline-flex', flexDirection: 'row-reverse', alignItems: 'center', gap: 5, height: 26, padding: '0 9px',
        font: 'inherit', fontSize: 12, fontWeight: 500, lineHeight: 1, whiteSpace: 'nowrap', borderRadius: 13,
        border: '1px solid ' + (lit ? 'transparent' : active ? 'rgba(20,184,166,.5)' : 'var(--dsw-alias-border-l2,rgba(255,255,255,.14))'),
        background: lit ? '#0d9488' : 'transparent', color: lit ? '#fff' : active ? '#14b8a6' : 'inherit',
        boxShadow: lit ? '0 0 0 3px rgba(20,184,166,.16)' : undefined, opacity: disabled ? .4 : 1, cursor: disabled ? 'default' : 'pointer',
        transition: 'background .12s, box-shadow .12s, border-color .12s' };
      return h('span', { style: { display: 'inline-flex', gap: 6, alignItems: 'center' } },
        h('button', { type: 'button', style, disabled: !!disabled, title: label, 'aria-label': label, 'aria-pressed': active,
          onClick: disabled ? undefined : active ? skywingTabRuntime.togglePause : () => skywingTabRuntime.start(sessionId, title) },
        active ? label : 'Skywing', h(SkywingLogo, { size: 14 })),
        !lock.locked && error && h('small', { role: 'alert' }, error));
    }
    // Composer dock. Row 1: status, bound session, pause and exit. Row 2: live options and the subtitle.
    function Dock({ sessionId }) {
      const { lock, state, main, background, playing, running, holding, subtitle, error, vision, autopilot, actuator } = useRuntime();
      if (!lock.locked) return null;
      const disabled = !owns(lock);
      const busy = running || state === 'executing';
      const label = lock.paused ? t('dockPaused') : busy ? t('dockExecuting') : playing && lock.speechOutputMode === 'mimo' ? t('dockMimo')
        : main === 'thinking' ? t('dockThinking') : lock.routeMode === 'escort_only' ? t('dockEscort') : state === 'speaking' ? t('dockSpeaking')
        : state === 'listening' ? t('listening') : state === 'connecting' ? t('connecting') : t('dockOffline');
      const tone = lock.paused ? 'warn' : state === 'error' ? 'bad' : busy || playing || main === 'thinking' || state === 'listening' || state === 'speaking' ? 'live'
        : lock.routeMode === 'escort_only' ? 'on' : state === 'connecting' ? 'warn' : undefined;
      const select = (key, name, choices) => h('select', { value: lock[key], disabled, title: name, 'aria-label': name,
        onChange: e => skywingTabRuntime.options({ [key]: optionValue(key, e.target.value) }) }, ...choices.map(o => h('option', { key: o.id, value: o.id }, o.name)));
      const piloting = autopilot?.active && !lock.paused && lock.routeMode === 'vision_stream';
      const voiced = lock.routeMode !== 'escort_only';
      return h('div', { className: 'sky dock' }, h('style', null, css),
        h('div', { className: 'row' }, h('span', { className: 'badge', 'data-tone': tone }, label),
          background && !lock.paused && h('span', { className: 'badge', role: 'status' }, t('dockBackground')),
          h('strong', { title: lock.sessionId }, lock.sessionTitle || lock.sessionId),
          sessionId !== lock.sessionId && h('button', { type: 'button', onClick: () => skywingTabRuntime.open(lock.sessionId) }, t('backToSession')),
          h('button', { type: 'button', disabled, className: lock.paused ? 'push primary' : 'push', onClick: skywingTabRuntime.togglePause }, lock.paused ? t('resume') : t('pause')),
          h('button', { type: 'button', className: 'danger', onClick: skywingTabRuntime.emergency }, t('exit')),
          piloting && h('span', { className: 'badge', role: 'status', 'data-tone': 'live' },
            t('pilotStep').replace('{step}', autopilot.maxSteps > 0 ? autopilot.step + '/' + autopilot.maxSteps : String(autopilot.step))),
          piloting && h('button', { type: 'button', disabled, className: 'danger', onClick: skywingTabRuntime.stopPilot }, t('stopPilot'))),
        h('div', { className: 'row' }, select('routeMode', t('routeLabel'), routes()), select('speechOutputMode', t('mouthLabel'), mouths()),
          actuator?.kind === 'dual-monitor' && h('select', { value: actuator.fallbackMode, disabled,
            title: t('fallback'), 'aria-label': t('fallback'), onChange: e => skywingTabRuntime.mode(e.target.value) },
            ...controlModes().map(o => h('option', { key: o.id, value: o.id }, o.name))),
          voiced && select('inputMode', t('inputMode'), inputs()),
          voiced && select('bargeInMode', t('bargeInMode'), interruptions()),
          voiced && (lock.inputMode === 'hold'
            ? h('button', { type: 'button', disabled: disabled || lock.paused, className: holding ? 'hot' : 'primary',
              style: { touchAction: 'none', userSelect: 'none' }, title: t('holdHint'),
              onPointerDown: e => {
                if (e.button !== 0 || e.isPrimary === false) return;
                e.currentTarget.setPointerCapture?.(e.pointerId); skywingTabRuntime.beginHold('pointer');
              },
              onPointerUp: () => skywingTabRuntime.endHold('pointer'),
              onPointerCancel: () => skywingTabRuntime.endHold('pointer', true),
              onLostPointerCapture: () => skywingTabRuntime.endHold('pointer', true),
            }, holding ? t('holdActive') : t('holdIdle'))
            : h('label', { title: t('silenceHint') }, t('pauseShort'), h('input', { key: lock.silenceMs, type: 'number',
              disabled, min: 500, max: 5000, step: 1, defaultValue: lock.silenceMs,
              onBlur: e => {
                const silenceMs = Number(e.target.value);
                if (!Number.isInteger(silenceMs) || silenceMs < 500 || silenceMs > 5000) e.target.value = lock.silenceMs;
                else if (silenceMs !== lock.silenceMs) void skywingTabRuntime.options({ silenceMs });
              }, onKeyDown: e => { if (e.key === 'Enter') e.currentTarget.blur(); },
            }), 'ms')),
          h('label', { className: 'check' }, h('input', { type: 'checkbox', disabled, checked: lock.autoSend,
            onChange: e => skywingTabRuntime.options({ autoSend: e.target.checked }) }), t('autoSend')),
          lock.routeMode === 'vision_stream' && select('videoFps', t('videoFps'), fpsOptions),
          lock.routeMode === 'vision_stream' && select('visionTargeting', t('visionTargeting'), targetingOptions()),
          lock.routeMode === 'vision_stream' && !lock.paused && vision?.active && h('span', { className: 'badge', title: visionStats(vision) + '\n' + t('visionHint'),
            'data-tone': vision.pausedByCursor ? 'warn' : 'live' }, vision.pausedByCursor ? t('visionPaused') : t('visionLive') + ' · ' + vision.fps + ' FPS'),
          (error || subtitle) && h('small', { role: 'status' }, error || subtitle.slice(-140))));
    }
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }));
        ctx.effect(() => skywingTabRuntime.init(ctx));
        const translate = ctx.locale.bind(NS);
        t = key => { const text = translate(key); return !text || text === key ? zh[key] : text; };
        const common = { locale: NS, inject: () => ({ t }) };
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({ ...common, name: 'plugins.bundle.config', key: NS },
          (props = {}) => props.view === 'summary' ? null : h(Panel, { t })));
        ctx.slots.inject('settings.section', () => ctx.slots.register({ ...common, name: 'settings.section', id: 'skywing', order: 65, label: () => t('nav') }, () => h(Panel, { t })));
        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({ name: 'conversation.input.right', id: 'dsh-skywing-btn', order: 85 }, Button));
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({ name: 'conversation.input.dock', id: 'dsh-skywing-dock', order: 15 }, Dock));

        // DSH 0.3.0+: a first-class page under the sidebar「更多」menu, and a mark beside the settings
        // entry. Both belong to hosts with scoped service injection, which is how the page reaches the
        // layout service to close itself; older hosts keep the four slots above and nothing else.
        if (typeof ctx.inject !== 'function') return;
        ctx.inject(['layout'], scoped => { layout = scoped.layout; });
        const mark = (owner = {}) => h(SkywingLogo, { size: owner.size ?? 16 });
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({ name: 'settings.section.icon', id: 'skywing', locale: NS }, mark));
        ctx.slots.inject('sidebar.panellist', () => {
          const offPage = ctx.slots.register({ ...common, name: 'main', key: NS },
            (props = {}) => h('div', { className: 'sky-standalone-page' }, h(Panel, { ...props, t, standalone: true })));
          const offRow = ctx.slots.register({ name: 'sidebar.panellist', id: NS, order: 55, label: () => t('nav'), locale: NS }, mark);
          return () => {
            leavePage();
            if (typeof offRow === 'function') offRow();
            if (typeof offPage === 'function') offPage();
          };
        });
      },
    };
  },
});

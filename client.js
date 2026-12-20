window.__ModuleLoader__.load({
  id: 'dsh-skywing',
  factory(require) {
    const { createElement: h, useEffect, useState, useRef } = require('react');
    const NS = 'dsh-skywing', API = '/skywing/api/';
    const zh = {
      inputMode: '说话方式', bargeInMode: '打断方式', silenceMs: '思考停顿静音时长 (ms)', silenceHint: '1500ms 默认 / 2500ms 慢思考 / 4000ms 长停顿', routeMode: '默认路由', speechOutputMode: '默认播报嘴', autoSend: '自动发送', mimoVoice: 'MiMo 音色', mimoBaseUrl: 'MiMo 接口地址', mimoModel: 'MiMo 模型',
      nav: 'Skywing 控屏与语音', desktop: '小脑与控屏设置', voice: '实时语音控屏', status: '运行状态与诊断',
      help: '配置指南', help1: '先选择 DSH 渠道（chatgpt、codex-link、antigravity、qianwen 等），再选支持视觉的模型。列表缺失时可手填 ID。',
      help2: '百炼：选北京或新加坡，填写对应 API Key。3.8 需要工作空间 ID，可自动检测；3.5 Flash 无需填写。',
      help3: 'Gemini Live：使用 Google AI Studio 的 Gemini API Key，可设置 HTTP 代理，如 http://127.0.0.1:18002。模型需在账号中可用。',
      help4: '仅文字控屏时不用开启语音，不产生实时语音费用。保存后下次任务或语音连接生效。',
      provider: '小脑渠道', model: '模型', custom: '自定义 ID', effort: '思考档位', safety: '安全模式', monitor: '默认屏幕', all: '全桌面',
      uia: '启用 UIA 控件定位', batch: '每批最多动作', steps: '默认最大步数', path: 'DeskDive 程序路径',
      save: '保存', discard: '撤销改动', saved: '已保存，下次任务或连接生效，无需重启 DSH。', error: '操作失败，请检查配置和连接。', loading: '正在读取…',
      kind: '语音服务', region: '区域', workspace: '工作空间 ID', speaker: '音色', audioOnly: '仅音频输入（不传屏幕画面）', proxy: 'HTTP 代理（可选）',
      detected: '已检测 ••••', empty: '未检测到', key: 'API Key（留空保留）',
      keyDashscope: '阿里云百炼 API Key（独立保存，不影响 Gemini）', keyGemini: 'Google Gemini API Key（独立保存，不影响百炼）',
      credDashscope: '百炼 Key', credGemini: 'Gemini Key',
      start: '开启实时语音控屏', stop: '停止语音', emergency: '一键急停',
      privacy: '开启后会发送麦克风音频、任务结果（包括委托主脑的回复摘要）与所请求的窗口标签给语音服务。控屏小脑另行接收截图。',
      mutex: '桌面锁', busy: '使用中', idle: '空闲', running: '已启动', off: '未启动', on: '已启用', unsupported: '不可用', test: '测试连接（仅握手）',
      connecting: '连接中', listening: '聆听中', speaking: '播报中', executing: '执行中', failure: '连接异常', send: '发送文字', user: '我', assistant: '助手', action: '动作',
      dirty: '请先保存改动', stopped: '已发送急停', retry: '重新读取',
    };
    const en = {
      inputMode: 'Input mode', bargeInMode: 'Interruption mode', silenceMs: 'Silence duration (ms)', silenceHint: '1500ms default / 2500ms thinking / 4000ms long pause', routeMode: 'Default route', speechOutputMode: 'Default speech output', autoSend: 'Auto send', mimoVoice: 'MiMo voice', mimoBaseUrl: 'MiMo base URL', mimoModel: 'MiMo model',
      nav: 'Skywing Control', desktop: 'Sub-brain & desktop', voice: 'Realtime voice', status: 'Diagnostics',
      help: 'Setup guide', help1: 'Choose a DSH provider (chatgpt, codex-link, antigravity, qianwen) and a vision model, or enter IDs manually.',
      help2: 'DashScope: select Beijing or Singapore and use the matching API key. 3.8 needs a workspace ID (auto-detection supported); 3.5 Flash does not.',
      help3: 'Gemini Live: use a Google AI Studio API key and an available model. Optional HTTP proxy: http://127.0.0.1:18002.',
      help4: 'For text-only desktop tasks, leave voice stopped. No realtime voice fees apply. Save before the next task or voice connection.',
      provider: 'Provider', model: 'Model', custom: 'Custom ID', effort: 'Reasoning effort', safety: 'Safety mode', monitor: 'Default monitor', all: 'Full desktop',
      uia: 'Enable UIA targeting', batch: 'Max batch actions', steps: 'Default max steps', path: 'DeskDive executable',
      save: 'Save', discard: 'Discard', saved: 'Saved for the next task or connection. No DSH restart required.', error: 'Request failed. Check settings and connection.', loading: 'Loading…',
      kind: 'Voice provider', region: 'Region', workspace: 'Workspace ID', speaker: 'Voice', audioOnly: 'Audio input only (no screen frames)', proxy: 'HTTP proxy (optional)',
      detected: 'Detected ••••', empty: 'Not detected', key: 'API key (blank to keep)',
      keyDashscope: 'DashScope API key (stored separately from Gemini)', keyGemini: 'Gemini API key (stored separately from DashScope)',
      credDashscope: 'DashScope key', credGemini: 'Gemini key',
      start: 'Start voice control', stop: 'Stop voice', emergency: 'Emergency stop',
      privacy: 'Voice sends microphone audio, task results (including delegated reply summaries) and requested window labels to the voice service. The desktop model separately receives screenshots.',
      mutex: 'Desktop lock', busy: 'Busy', idle: 'Idle', running: 'Running', off: 'Inactive', on: 'Enabled', unsupported: 'Unavailable', test: 'Test connection (handshake only)',
      connecting: 'Connecting', listening: 'Listening', speaking: 'Speaking', executing: 'Executing', failure: 'Connection error', send: 'Send text', user: 'You', assistant: 'Assistant', action: 'Action',
      dirty: 'Save changes first', stopped: 'Emergency stop sent', retry: 'Reload',
    };
    const kinds = ['dashscope-qwen-omni-realtime', 'gemini-live'];
    const presets = [
      ['qwen3.8-omni-flash-realtime', 'qwen3.5-omni-flash-realtime', 'qwen3.5-omni-plus-realtime', 'qwen-omni-turbo-realtime'],
      ['gemini-4-live', 'gemini-2.5-flash-native-audio-preview-09-2025', 'gemini-live-2.5-flash-preview'],
    ];
    const css = `
      .sky-m2 { display:grid; gap:16px; color:var(--dsw-alias-label-primary); font-size:14px; line-height:1.55; max-width:920px; min-width:0 }
      .sky-m2 h2,.sky-m2 p { margin:0 } .sky-m2 summary {cursor:pointer;font-weight:600}
      .sky-m2 details,.sky-m2 article { padding:14px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:var(--dsw-alias-bg-layer-2) }
      .sky-m2 .row { display:flex; flex-wrap:wrap; gap:8px; align-items:center }
      .sky-m2 .fields { display:grid; gap:14px; grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr)) }
      .sky-m2 label { display:grid; gap:5px; align-content:start; color:var(--dsw-alias-label-secondary); min-width:0 }
      .sky-m2 :is(button,select,input) { font:inherit; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); border:1px solid var(--dsw-alias-border-l2); border-radius:8px; padding:7px 11px; min-width:0; max-width:100% }
      .sky-m2 :is(button,select) {cursor:pointer} .sky-m2 button:hover {border-color:var(--dsw-alias-brand-primary)} .sky-m2 button:disabled {opacity:.5;cursor:default}
      .sky-m2 button.primary {background:var(--dsw-alias-brand-primary);color:white} .sky-m2 button.danger {background:var(--dsw-alias-state-error-primary,#b72032);color:white;font-weight:700}
      .sky-m2 .large button {padding:12px 18px} .sky-m2 .badge {border:1px solid var(--dsw-alias-border-l2);border-radius:24px;padding:3px 10px}
      .sky-m2 small {color:var(--dsw-alias-label-secondary)} .sky-m2 .feed {max-height:210px;overflow:auto;overflow-wrap:anywhere;white-space:pre-wrap}
    `;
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
      if (e?.code === 'locked_by_other') return 'Skywing 正在另一对话或标签页运行中。';
      if (e?.code === 'session_create_unavailable') return '当前界面尚未建立对话，请先点进一个对话后再开启 Skywing。';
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
        catch { if (!closed) onError(); } finally { uploading = false; }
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
          stream.getAudioTracks()[0].onended = onError;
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
            if (queue.length >= 12) return onError();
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
    const routes = [{ id: 'realtime_butler', name: '实时管家 (0.3s秒回)' }, { id: 'conversation', name: '对话+控屏 (主脑前台)' }, { id: 'direct_subbrain', name: '极速纯控屏' }, { id: 'escort_only', name: '0费护航' }];
    const inputs = [{ id: 'toggle', name: '自由说 · 停顿发送' }, { id: 'hold', name: '按住说话 · 松手才发' }];
    const interruptions = [{ id: 'auto', name: '自动发声打断' }, { id: 'manual', name: '手动打断' }];
    const mouths = [{ id: 'mimo', name: '小米 MiMo (免费)' }, { id: 'mute', name: '静音省钱' }, { id: 'realtime', name: 'Realtime 原生' }];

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
          if (typeof ui?.openSession === 'function') return ui.openSession(id);
        }
        update({ error: '请从会话列表打开控屏对话' });
      }
      let holding, ctrlTimer, recorded = false;
      function closeMic() {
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
      function failed(e) { update({ error: reason(e, 'Skywing 操作失败，请检查连接和配置。') }); }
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
          update({ error: reason(e, '麦克风或实时连接失败，请检查权限与凭据后重试。') });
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
        if (lock.paused || prev.lockedAt !== lock.lockedAt) pending = '';
        update({ lock, ...(changed && { main: 'idle', playing: false, error: '', entries: [], subtitle: '' }) });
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
          if (!owns(lock) || lock.paused || lock.routeMode !== 'realtime_butler' || lock.lockedAt !== e.lockedAt || lock.sessionId !== e.sessionId) return;
          void (async () => {
            const session = service('sessions')?.binding?.(lock.sessionId)?.session;
            if (typeof session?.prompt !== 'function') throw new Error('未能发送到控屏对话');
            const result = await session.prompt([{ type: 'text', text: e.request }], 'queue');
            if (result?.ok === false) throw new Error('未能发送到控屏对话');
          })().catch(failed);
          return;
        }
        if (type === 'desktop') update({ running: e.running });
        if (type === 'state') {
          update({ state: e.state });
          if (e.state === 'error') {
            closeMic();
            const last = snapshot.entries.at(-1);
            const detail = last?.type === 'action' && typeof last.text === 'string' && last.text.startsWith('语音服务错误') ? last.text : '';
            update({ error: detail || '语音服务连接异常，请检查网络、代理或凭据。' });
          }
        }
        if (type === 'main_turn') update({ main: e.state });
        if (type === 'barge_in') { mic?.flush(); update({ main: 'idle' }); }
        if (type === 'utterance') { void deliver(e).catch(() => update({ error: '未能发送到控屏对话，请检查会话。' })); return; }
        if (type === 'audio_delta' && snapshot.lock.speechOutputMode === 'realtime') mic?.play(e.audio);
        if (type === 'tts_audio' && snapshot.lock.speechOutputMode === 'mimo') {
          mic?.play(e.data, true); update({ subtitle: e.caption });
        }
        if (e.text) {
          if (e.role === 'assistant' && snapshot.lock.routeMode === 'conversation' && snapshot.lock.speechOutputMode !== 'realtime') return;
          const entries = snapshot.entries.slice(-29), last = entries.at(-1);
          if (last?.role === 'assistant' && e.role === 'assistant') entries[entries.length - 1] = { ...e, text: (last.text + e.text).slice(-2000) };
          else if (last?.role === 'user' && last.final === false && e.role === 'user') entries[entries.length - 1] = e;
          else entries.push(e);
          update({ entries, subtitle: entries.at(-1).text });
        }
      }
      function ensureStream() {
        if (typeof EventSource === 'undefined') return;
        if (stream && stream.readyState !== 2) return;
        if (stream) { try { stream.close(); } catch {} stream = undefined; }
        stream = new EventSource(originBase() + API + 'events' + query, { withCredentials: true });
        stream.onopen = () => { connected = true; update({ error: '' }); for (const finish of [...opened]) finish(true); };
        stream.onerror = () => { connected = false; if (snapshot.lock.locked) update({ error: '正在重连 Skywing…' }); };
        for (const type of ['lock', 'state', 'desktop', 'transcript', 'utterance', 'audio_delta', 'barge_in', 'action', 'main_turn', 'main_brain_dispatch', 'tts_audio']) {
          stream.addEventListener(type, event => receive(type, JSON.parse(event.data)));
        }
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
        async start(sessionId, sessionTitle) {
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
        },
        open, togglePause, beginHold, endHold, release: () => stop(), emergency: () => stop(true),
        options: patch => { unlockAudio(); return api('lock/options' + lease(snapshot.lock), patch).catch(failed); },
      };
    })();
    function useRuntime() {
      const [value, set] = useState(skywingTabRuntime.read);
      useEffect(() => skywingTabRuntime.subscribe(set), []);
      return value;
    }
    function Panel({ t }) {
      const [tab, setTab] = useState('desktop'), [data, setData] = useState(), [patch, setPatch] = useState({});
      const [secrets, setSecrets] = useState({ dashscope: '', gemini: '', mimo: '' }), [notice, notify] = useState(''), [status, setStatus] = useState({});
      const { state, entries, lock, error } = useRuntime();
      const [utterance, setUtterance] = useState('');
      const feed = useRef();
      const dirty = Object.values(secrets).some(Boolean) || !!Object.keys(patch).length;
      const failed = e => notify(reason(e, t('error')));
      const load = () => api('config').then(setData).catch(failed);
      useEffect(() => {
        load();
        let gone = false;
        const refresh = () => api('status').then(s => { if (!gone) setStatus(s); }).catch(failed);
        refresh();
        const timer = setInterval(refresh, 3500);
        return () => { gone = true; clearInterval(timer); };
      }, []);
      useEffect(() => { if (feed.current) feed.current.scrollTop = feed.current.scrollHeight; }, [entries, tab]);
      const button = (text, onClick, className = '', disabled = false) => h('button', { type: 'button', className, disabled, onClick }, text);
      if (!data) return h('div', null, notice || t('loading'), notice && button(t('retry'), load));
      const value = (group, key) => patch[group]?.[key] ?? data.config[group][key] ?? '';
      const gemini = value('voice', 'kind') === kinds[1];
      const dsCred = data.voiceCredentials?.dashscope ?? (data.config.voice.kind === kinds[0] ? data.voiceCredentialStatus : {});
      const gmCred = data.voiceCredentials?.gemini ?? (data.config.voice.kind === kinds[1] ? data.voiceCredentialStatus : {});
      const cred = gemini ? gmCred : dsCred;
      function change(group, key, val) {
        notify('');
        setPatch(prev => ({ ...prev, [group]: { ...prev[group], [key]: val,
          ...(key === 'routeMode' && { speechOutputMode: val === 'conversation' ? 'mimo' : val === 'escort_only' ? 'mute' : 'realtime' }),
          ...(key === 'kind' && { model: presets[kinds.indexOf(val)][0] }), ...(key === 'provider' && { model: data.models[val]?.[0]?.id ?? '' }) } }));
      }
      function field(label, group, key, choices, custom = false, attrs = {}) {
        const current = value(group, key), update = e => change(group, key, e.target.value);
        const rows = choices?.map(x => typeof x === 'string' ? { id: x } : x);
        return h('label', null, t(label), rows && h('select', { value: rows.some(x => x.id === current) ? current : '', onChange: update },
          custom && h('option', { value: '' }, t('custom')), ...rows.map(x => h('option', { key: x.id, value: x.id }, x.name || x.id))),
          (!rows || custom) && h('input', { value: current, onChange: update, placeholder: custom ? t('custom') : '', ...attrs }));
      }
      const toggle = (label, group, key) => h('label', { className: 'row' }, h('input', { type: 'checkbox', checked: value(group, key), onChange: e => change(group, key, e.target.checked) }), t(label));
      const number = (label, key, max) => field(label, 'subBrain', key, null, false, { type: 'number', min: 1, max, onChange: e => change('subBrain', key, Number(e.target.value)) });
      const reset = () => { setPatch({}); setSecrets({ dashscope: '', gemini: '', mimo: '' }); notify(''); };
      const save = async () => {
        try {
          const body = { config: patch };
          if (secrets.dashscope.trim()) body.dashscopeApiKey = secrets.dashscope.trim();
          if (secrets.gemini.trim()) body.geminiApiKey = secrets.gemini.trim();
          if (secrets.mimo.trim()) body.mimoApiKey = secrets.mimo.trim();
          const result = await api('config', body);
          setData({ ...data, ...result }); reset(); notify(t('saved'));
        } catch (e) { failed(e); }
      };
      const emergency = button('停止并释放', skywingTabRuntime.emergency, 'danger');
      const badge = h('span', { className: 'badge' }, t(state === 'error' ? 'failure' : state));
      const controls = h('div', { className: 'row' }, button(t('save'), save, 'primary', !dirty), button(t('discard'), reset, '', !dirty), dirty && h('small', null, t('dirty')));
      return h('section', { className: 'sky-m2' }, h('style', null, css),
        h('div', { className: 'row' }, h('h2', null, t('nav')), badge,
          lock.locked ? '锁定：' + (lock.sessionTitle || lock.sessionId) : '未锁定',
          button('新建控屏对话', () => skywingTabRuntime.start(), 'primary', dirty || lock.locked), emergency),
        h('details', null, h('summary', null, t('help')), h('ol', null, ...[1, 2, 3, 4].map(n => h('li', { key: n }, t('help' + n))))),
        h('nav', { className: 'row' }, ...['desktop', 'voice', 'status'].map(id => button(t(id), () => setTab(id), tab === id ? 'primary' : ''))),
        (error || notice) && h('p', { role: 'status' }, error || notice),
        tab === 'desktop' && h('article', { className: 'fields' },
          field('provider', 'subBrain', 'provider', data.providers, true), field('model', 'subBrain', 'model', data.models[value('subBrain', 'provider')] ?? [], true),
          field('effort', 'subBrain', 'reasoningEffort', ['none', 'low', 'medium', 'high']), field('safety', 'safety', 'mode', ['tiered', 'step-confirm', 'unrestricted']),
          field('monitor', 'actuator', 'defaultMonitorId', [{ id: '', name: t('all') }, '\\\\.\\DISPLAY1', '\\\\.\\DISPLAY2']), toggle('uia', 'uia', 'enabled'),
          number('batch', 'maxBatchActions', 10), number('steps', 'defaultMaxSteps', 50), field('path', 'actuator', 'binaryPath')),
        tab === 'voice' && h('div', { className: 'row' },
          h('span', { className: 'badge' }, `${t('credDashscope')}: ${dsCred?.configured ? `${t('detected')} · ${dsCred.source}` : t('empty')}`),
          h('span', { className: 'badge' }, `${t('credGemini')}: ${gmCred?.configured ? `${t('detected')} · ${gmCred.source}` : t('empty')}`),
          h('span', { className: 'badge' }, '小米 MiMo: ' + (data.mimoCredential?.configured ? (data.mimoCredential.source === 'voice-mode' ? '已复用 · voice-mode' : '已检测 · ' + data.mimoCredential.source) : '未配置'))),
        tab === 'voice' && h('article', { className: 'fields' },
          field('routeMode', 'voice', 'routeMode', routes), field('speechOutputMode', 'voice', 'speechOutputMode', mouths), toggle('autoSend', 'voice', 'autoSend'),
          field('kind', 'voice', 'kind', [{ id: kinds[0], name: 'DashScope · Qwen Omni' }, { id: kinds[1], name: 'Gemini Live' }]),
          field('model', 'voice', 'model', presets[Number(gemini)], true),
          gemini ? field('proxy', 'voice', 'proxyUrl', null, false, { placeholder: 'http://127.0.0.1:18002' }) : field('region', 'voice', 'region', ['beijing', 'singapore']),
          !gemini && field('workspace', 'voice', 'workspaceId', null, false, { type: 'password', autoComplete: 'new-password', placeholder: t(dsCred?.workspaceIdConfigured ? 'detected' : 'empty') }),
          field('inputMode', 'voice', 'inputMode', inputs), field('bargeInMode', 'voice', 'bargeInMode', interruptions),
          h('div', null, field('silenceMs', 'voice', 'silenceMs', null, false, { type: 'number', min: 500, max: 5000, step: 1,
            onChange: e => change('voice', 'silenceMs', Number(e.target.value)) }), h('small', null, t('silenceHint'))),
          !gemini && field('speaker', 'voice', 'voice', ['Tina', 'Cherry', 'Ethan']), toggle('audioOnly', 'voice', 'audioOnly'),
          h('label', null, t(gemini ? 'keyGemini' : 'keyDashscope'),
            h('input', {
              type: 'password',
              autoComplete: 'new-password',
              value: gemini ? secrets.gemini : secrets.dashscope,
              placeholder: cred?.configured ? `${t('detected')} · ${cred.source}` : t('empty'),
              onChange: e => setSecrets(prev => ({ ...prev, [gemini ? 'gemini' : 'dashscope']: e.target.value })),
            }))),
        tab === 'voice' && h('article', null, h('strong', null, '小米 MiMo 免费语音输出配置'),
          h('div', { className: 'fields' },
            h('label', null, '小米 MiMo API Key', h('input', { type: 'password', autoComplete: 'new-password', value: secrets.mimo,
              placeholder: '留空保留或自动复用', onChange: e => setSecrets(prev => ({ ...prev, mimo: e.target.value })) })),
            field('mimoVoice', 'voice', 'mimoVoice', null, false, { placeholder: data.mimoCredential?.voice || 'mimo_default' }),
            field('mimoBaseUrl', 'voice', 'mimoBaseUrl', null, false, { placeholder: 'https://api.xiaomimimo.com/v1' }),
            field('mimoModel', 'voice', 'mimoModel', null, false, { placeholder: 'mimo-v2.5-tts' })),
          h('ol', null,
            h('li', null, '打开', h('a', { href: 'https://platform.xiaomimimo.com', target: '_blank', rel: 'noreferrer' }, '小米 MiMo 开放平台'), '登录并创建免费 API Key（额度以平台为准）。'),
            h('li', null, '粘贴到上方「小米 MiMo API Key」并保存。密钥仅存于本机 ~/.dsh/skywing/secrets.json，不写入仓库，仅向所配置的语音接口发送鉴权。更换自定义地址时请重新输入密钥。'),
            h('li', null, '将播报嘴设为「小米 MiMo（免费）」，实时语音仅收音转字，主脑回复交给 MiMo 朗读。已配置 dsh-voice-mode 可直接复用，无需重填。'))),
        tab !== 'status' && controls,
        tab === 'voice' && h('small', null, t('privacy')),
        tab === 'voice' && lock.locked && h(Dock, {}),
        tab === 'voice' && h('article', { className: 'feed', ref: feed, role: 'log' }, ...entries.map((e, i) => h('p', { key: i }, t(e.role || 'action'), ': ', e.text))),
        tab === 'voice' && h('div', { className: 'row' }, h('input', { value: utterance, onChange: e => setUtterance(e.target.value), placeholder: t('send') }),
          button(t('send'), () => api('voice/text' + lease(lock), { text: utterance }).then(() => setUtterance('')).catch(failed), '', !utterance || !owns(lock) || lock.paused || !['direct_subbrain', 'realtime_butler'].includes(lock.routeMode) || state === 'idle')),
        tab === 'status' && h('article', null, h('p', null, t('mutex'), ': ', t(status.mutex?.locked ? 'busy' : 'idle')),
          h('p', null, 'DeskDive: ', t(status.actuator?.running ? 'running' : 'off')),
          h('p', null, 'UIA: ', t(!status.uia?.supported ? 'unsupported' : status.uia.enabled ? 'on' : 'off')),
          button(t('test'), () => api('voice/test' + query, {}).then(() => notify('HTTP 101 · Switching Protocols')).catch(failed), 'primary', dirty), dirty && t('dirty')));
    }
    function Button({ sessionId, useSession, useInput, inputActions }) {
      const { lock, error } = useRuntime();
      const active = owns(lock) && sessionId === lock.sessionId;
      const disabled = lock.locked && !active;
      const running = typeof useSession === 'function' && useSession(s => s?.running ?? false);
      const title = typeof useSession === 'function' ? useSession(s => s?.title) : undefined;
      const draft = typeof useInput === 'function' ? useInput(s => s?.draft ?? '') : '';
      useEffect(() => active ? skywingTabRuntime.view({ sessionId, inputActions, running, draft }) : undefined,
        [active, sessionId, inputActions, running, draft]);
      const label = disabled ? 'Skywing 正在另一对话运行中，请先停止后再切换' : active ? (lock.paused ? '已暂停 · 点恢复' : '控屏中 · 点暂停') : '开启 Skywing 控屏';
      const style = { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 14, padding: '4px 8px',
        background: active ? '#087969' : 'transparent', color: active ? 'white' : 'inherit', fontSize: 12,
        boxShadow: active ? '0 0 9px #16be9e66' : undefined, opacity: disabled ? .45 : 1, cursor: disabled ? 'default' : 'pointer' };
      return h('span', { style: { display: 'inline-flex', gap: 3, alignItems: 'center' } },
        h('button', { type: 'button', style, disabled: !!disabled, title: label, 'aria-label': label,
          onClick: disabled ? undefined : active ? skywingTabRuntime.togglePause : () => skywingTabRuntime.start(sessionId, title) }, active ? label : 'Skywing'),
        !lock.locked && error && h('small', { role: 'alert' }, error));
    }
    function Dock({ sessionId }) {
      const { lock, state, main, playing, running, holding, subtitle, error } = useRuntime();
      if (!lock.locked) return null;
      const disabled = !owns(lock);
      const label = lock.paused ? '已暂停（点恢复继续）' : running || state === 'executing' ? '控屏执行中' : playing && lock.speechOutputMode === 'mimo' ? 'MiMo 播报中'
        : main === 'thinking' ? '主脑处理中' : lock.routeMode === 'escort_only' ? '0费护航中' : state === 'speaking' ? '实时播报中'
        : state === 'listening' ? '聆听中' : state === 'connecting' ? '连接中' : '语音未连接';
      const select = (key, name, options) => h('select', { value: lock[key], disabled, title: name, 'aria-label': name,
        onChange: e => skywingTabRuntime.options({ [key]: e.target.value }) }, ...options.map(o => h('option', { key: o.id, value: o.id }, o.name)));
      return h('div', { className: 'sky-m2', style: { fontSize: 12, gap: 4 } }, h('style', null, css),
        h('div', { className: 'row' }, h('span', { className: 'badge' }, label),
          h('strong', { title: lock.sessionId, style: { maxWidth: 155, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' } }, lock.sessionTitle || lock.sessionId),
          sessionId !== lock.sessionId && h('button', { type: 'button', onClick: () => skywingTabRuntime.open(lock.sessionId) }, '回到控屏对话'),
          h('button', { type: 'button', disabled, style: { marginLeft: 'auto', fontWeight: 700, color: '#102219',
            background: lock.paused ? '#4ade80' : '#fbbf24' }, onClick: skywingTabRuntime.togglePause }, lock.paused ? '恢复' : '暂停'),
          h('button', { type: 'button', className: 'danger', onClick: skywingTabRuntime.emergency }, '退出控屏')),
        h('div', { className: 'row' }, select('routeMode', '路由模式', routes), select('speechOutputMode', '播报嘴', mouths),
          lock.routeMode !== 'escort_only' && select('inputMode', '说话方式', inputs),
          lock.routeMode !== 'escort_only' && select('bargeInMode', '打断方式', interruptions),
          lock.routeMode !== 'escort_only' && (lock.inputMode === 'hold'
            ? h('button', { type: 'button', disabled: disabled || lock.paused, className: holding ? 'danger' : 'primary',
              style: { touchAction: 'none', userSelect: 'none' }, title: '松手发送，Esc 取消',
              onPointerDown: e => {
                if (e.button !== 0 || e.isPrimary === false) return;
                e.currentTarget.setPointerCapture?.(e.pointerId); skywingTabRuntime.beginHold('pointer');
              },
              onPointerUp: () => skywingTabRuntime.endHold('pointer'),
              onPointerCancel: () => skywingTabRuntime.endHold('pointer', true),
              onLostPointerCapture: () => skywingTabRuntime.endHold('pointer', true),
            }, holding ? '松手发送 · Esc 取消' : '按住说话 (或长按 Ctrl)')
            : h('label', { className: 'row', title: zh.silenceHint }, '停顿', h('input', { key: lock.silenceMs, type: 'number',
              disabled, min: 500, max: 5000, step: 1, defaultValue: lock.silenceMs, style: { width: 78 },
              onBlur: e => {
                const silenceMs = Number(e.target.value);
                if (!Number.isInteger(silenceMs) || silenceMs < 500 || silenceMs > 5000) e.target.value = lock.silenceMs;
                else if (silenceMs !== lock.silenceMs) void skywingTabRuntime.options({ silenceMs });
              }, onKeyDown: e => { if (e.key === 'Enter') e.currentTarget.blur(); },
            }), 'ms')),
          h('label', { className: 'row' }, h('input', { type: 'checkbox', disabled, checked: lock.autoSend,
            onChange: e => skywingTabRuntime.options({ autoSend: e.target.checked }) }), '自动发送'),
          (error || subtitle) && h('small', { role: 'status', style: { overflowWrap: 'anywhere' } }, error || subtitle.slice(-140))));
    }
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }));
        ctx.effect(() => skywingTabRuntime.init(ctx));
        const translate = ctx.locale.bind(NS);
        const t = key => { const text = translate(key); return !text || text === key ? zh[key] : text; };
        const common = { locale: NS, inject: () => ({ t }) };
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({ ...common, name: 'plugins.bundle.config', key: NS },
          (props = {}) => props.view === 'summary' ? null : h(Panel, { t })));
        ctx.slots.inject('settings.section', () => ctx.slots.register({ ...common, name: 'settings.section', id: 'skywing', order: 65, label: () => t('nav') }, () => h(Panel, { t })));
        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({ name: 'conversation.input.right', id: 'dsh-skywing-btn', order: 85 }, Button));
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({ name: 'conversation.input.dock', id: 'dsh-skywing-dock', order: 15 }, Dock));
      },
    };
  },
});

window.__ModuleLoader__.load({
  id: 'dsh-skywing',
  factory(require) {
    const { createElement: h, useEffect, useState, useRef } = require('react');
    const NS = 'dsh-skywing', API = '/skywing/api/';
    const zh = {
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
      privacy: '开启后会发送麦克风音频、任务结果与所请求的窗口标签给语音服务。控屏小脑另行接收截图。',
      mutex: '桌面锁', busy: '使用中', idle: '空闲', running: '已启动', off: '未启动', on: '已启用', unsupported: '不可用', test: '测试连接（仅握手）',
      connecting: '连接中', listening: '聆听中', speaking: '播报中', executing: '执行中', failure: '连接异常', send: '发送文字', user: '我', assistant: '助手', action: '动作',
      dirty: '请先保存改动', stopped: '已发送急停', retry: '重新读取',
    };
    const en = {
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
      privacy: 'Voice sends microphone audio, task results and requested window labels to the voice service. The desktop model separately receives screenshots.',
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
    async function api(path, value, signal) {
      const binary = value instanceof ArrayBuffer;
      const response = await fetch(API + path, { method: value === undefined ? 'GET' : 'POST', signal,
        headers: { 'content-type': binary ? 'application/octet-stream' : 'application/json' },
        body: binary ? value : JSON.stringify(value) });
      if (!response.ok) throw new Error('Request rejected');
      return response.json();
    }

    // One ordered upload at a time. Bound the queue so slow connections cannot replay stale commands.
    function media(onError) {
      const ctx = new AudioContext(), active = new Set(), controller = new AbortController();
      const queue = [];
      let stream, node, source, next = 0, uploading = false, closed = false, phase = 0, sum = 0, count = 0;
      async function pump() {
        if (uploading) return;
        uploading = true;
        try { while (!closed && queue.length) await api('voice/audio', queue.shift(), controller.signal); }
        catch { if (!closed) onError(); } finally { uploading = false; }
      }
      function flush() { for (const n of active) n.stop(); active.clear(); next = 0; }
      function stopTracks() { stream?.getTracks().forEach(track => track.stop()); }
      return {
        flush,
        async acquire() {
          await ctx.resume();
          stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
          if (closed) { stopTracks(); return; }
          stream.getAudioTracks()[0].onended = onError;
        },
        begin() {
          source = ctx.createMediaStreamSource(stream);
          node = ctx.createScriptProcessor(4096, 1, 1);
          node.onaudioprocess = event => {
            if (closed) return;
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
            queue.push(new Int16Array(out).buffer); pump();
          };
          source.connect(node); node.connect(ctx.destination);
        },
        play(audio) {
          if (closed) return;
          const bytes = Uint8Array.from(atob(audio), c => c.charCodeAt(0));
          const pcm = new Int16Array(bytes.buffer), buffer = ctx.createBuffer(1, pcm.length, 24000);
          const samples = buffer.getChannelData(0);
          for (let i = 0; i < pcm.length; i++) samples[i] = pcm[i] / 32768;
          const n = ctx.createBufferSource(); n.buffer = buffer; n.connect(ctx.destination);
          active.add(n); n.onended = () => active.delete(n);
          next = Math.max(next, ctx.currentTime + .015); n.start(next); next += buffer.duration;
        },
        close() { closed = true; controller.abort(); flush(); node?.disconnect(); source?.disconnect(); stopTracks(); void ctx.close(); },
      };
    }

    function Panel({ t }) {
      const [tab, setTab] = useState('desktop'), [data, setData] = useState(), [patch, setPatch] = useState({});
      const [secrets, setSecrets] = useState({ dashscope: '', gemini: '' }), [notice, notify] = useState(''), [status, setStatus] = useState({});
      const [state, setState] = useState('idle'), [entries, setEntries] = useState([]), [utterance, setUtterance] = useState('');
      const mic = useRef(), feed = useRef(), live = useRef(false);
      const dirty = !!secrets.dashscope || !!secrets.gemini || !!Object.keys(patch).length;
      const failed = () => notify(t('error'));
      const load = () => api('config').then(setData).catch(failed);
      function release() { const m = mic.current; mic.current = null; m?.close(); return m; }
      function stop(emergency = false) {
        release();
        api(emergency ? 'emergency-stop' : 'voice/stop', {}).then(() => { if (emergency) notify(t('stopped')); }).catch(failed);
      }
      async function start() {
        if (mic.current) return;
        notify('');
        let m;
        try {
          m = media(() => { if (mic.current === m) { stop(); failed(); } });
          mic.current = m;
          await m.acquire();
          if (mic.current !== m) return;
          if (!live.current) throw new Error('No event stream');
          await api('voice/start', {});
          if (mic.current !== m) { await api('voice/stop', {}); return; }
          m.started = true; m.begin();
        } catch { if (mic.current === m) { if (m?.started) stop(); else release(); failed(); } }
      }
      useEffect(() => {
        load();
        let gone = false;
        const refresh = () => api('status').then(s => { if (!gone) setStatus(s); }).catch(failed);
        refresh();
        const timer = setInterval(refresh, 3500);
        const stream = new EventSource(API + 'voice/events');
        stream.onopen = () => { live.current = true; };
        stream.onerror = () => { live.current = false; if (mic.current) { stop(); failed(); } };
        stream.onmessage = ({ data }) => {
          const e = JSON.parse(data);
          if (e.type === 'audio_delta') mic.current?.play(e.audio);
          if (e.type === 'barge_in') mic.current?.flush();
          if (e.type === 'state') {
            setState(e.state);
            if (e.state === 'error' || (e.state === 'idle' && mic.current?.started)) release();
          }
          if (e.text) setEntries(prev => {
            const lines = prev.slice(-29), last = lines.at(-1);
            if (last?.role === 'assistant' && e.role === 'assistant') lines[lines.length - 1] = { ...e, text: (last.text + e.text).slice(-2000) };
            else lines.push(e);
            return lines;
          });
        };
        const leave = () => { if (release()) fetch(API + 'voice/stop', { method: 'POST', keepalive: true }).catch(() => {}); };
        window.addEventListener('pagehide', leave);
        return () => { gone = true; clearInterval(timer); stream.close(); leave(); window.removeEventListener('pagehide', leave); };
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
      const reset = () => { setPatch({}); setSecrets({ dashscope: '', gemini: '' }); notify(''); };
      const save = async () => {
        try {
          const body = { config: patch };
          if (secrets.dashscope.trim()) body.dashscopeApiKey = secrets.dashscope.trim();
          if (secrets.gemini.trim()) body.geminiApiKey = secrets.gemini.trim();
          const result = await api('config', body);
          setData({ ...data, ...result }); reset(); notify(t('saved'));
        } catch { failed(); }
      };
      const emergency = button(t('emergency'), () => stop(true), 'danger');
      const badge = h('span', { className: 'badge' }, t(state === 'error' ? 'failure' : state));
      const controls = h('div', { className: 'row' }, button(t('save'), save, 'primary', !dirty), button(t('discard'), reset, '', !dirty), dirty && h('small', null, t('dirty')));
      return h('section', { className: 'sky-m2' }, h('style', null, css),
        h('div', { className: 'row' }, h('h2', null, t('nav')), badge, tab !== 'voice' && emergency),
        h('details', null, h('summary', null, t('help')), h('ol', null, ...[1, 2, 3, 4].map(n => h('li', { key: n }, t('help' + n))))),
        h('nav', { className: 'row' }, ...['desktop', 'voice', 'status'].map(id => button(t(id), () => setTab(id), tab === id ? 'primary' : ''))),
        notice && h('p', { role: 'status' }, notice),
        tab === 'desktop' && h('article', { className: 'fields' },
          field('provider', 'subBrain', 'provider', data.providers, true), field('model', 'subBrain', 'model', data.models[value('subBrain', 'provider')] ?? [], true),
          field('effort', 'subBrain', 'reasoningEffort', ['none', 'low', 'medium', 'high']), field('safety', 'safety', 'mode', ['tiered', 'step-confirm', 'unrestricted']),
          field('monitor', 'actuator', 'defaultMonitorId', [{ id: '', name: t('all') }, '\\\\.\\DISPLAY1', '\\\\.\\DISPLAY2']), toggle('uia', 'uia', 'enabled'),
          number('batch', 'maxBatchActions', 10), number('steps', 'defaultMaxSteps', 50), field('path', 'actuator', 'binaryPath')),
        tab === 'voice' && h('div', { className: 'row' },
          h('span', { className: 'badge' }, `${t('credDashscope')}: ${dsCred?.configured ? `${t('detected')} · ${dsCred.source}` : t('empty')}`),
          h('span', { className: 'badge' }, `${t('credGemini')}: ${gmCred?.configured ? `${t('detected')} · ${gmCred.source}` : t('empty')}`)),
        tab === 'voice' && h('article', { className: 'fields' },
          field('kind', 'voice', 'kind', [{ id: kinds[0], name: 'DashScope · Qwen Omni' }, { id: kinds[1], name: 'Gemini Live' }]),
          field('model', 'voice', 'model', presets[Number(gemini)], true),
          gemini ? field('proxy', 'voice', 'proxyUrl', null, false, { placeholder: 'http://127.0.0.1:18002' }) : field('region', 'voice', 'region', ['beijing', 'singapore']),
          !gemini && field('workspace', 'voice', 'workspaceId', null, false, { type: 'password', autoComplete: 'new-password', placeholder: t(dsCred?.workspaceIdConfigured ? 'detected' : 'empty') }),
          !gemini && field('speaker', 'voice', 'voice', ['Tina', 'Cherry', 'Ethan']), toggle('audioOnly', 'voice', 'audioOnly'),
          h('label', null, t(gemini ? 'keyGemini' : 'keyDashscope'),
            h('input', {
              type: 'password',
              autoComplete: 'new-password',
              value: gemini ? secrets.gemini : secrets.dashscope,
              placeholder: cred?.configured ? `${t('detected')} · ${cred.source}` : t('empty'),
              onChange: e => setSecrets(prev => ({ ...prev, [gemini ? 'gemini' : 'dashscope']: e.target.value })),
            }))),
        tab !== 'status' && controls,
        tab === 'voice' && h('small', null, t('privacy')),
        tab === 'voice' && h('div', { className: 'row large' }, button(t('start'), start, 'primary', dirty || !['error', 'idle'].includes(state)), button(t('stop'), () => stop()), emergency),
        tab === 'voice' && h('article', { className: 'feed', ref: feed, role: 'log' }, ...entries.map((e, i) => h('p', { key: i }, t(e.role || 'action'), ': ', e.text))),
        tab === 'voice' && h('div', { className: 'row' }, h('input', { value: utterance, onChange: e => setUtterance(e.target.value), placeholder: t('send') }),
          button(t('send'), () => api('voice/text', { text: utterance }).then(() => setUtterance('')).catch(failed), '', !utterance || !mic.current?.started)),
        tab === 'status' && h('article', null, h('p', null, t('mutex'), ': ', t(status.mutex?.locked ? 'busy' : 'idle')),
          h('p', null, 'DeskDive: ', t(status.actuator?.running ? 'running' : 'off')),
          h('p', null, 'UIA: ', t(!status.uia?.supported ? 'unsupported' : status.uia.enabled ? 'on' : 'off')),
          button(t('test'), () => api('voice/test', {}).then(() => notify('HTTP 101 · Switching Protocols')).catch(failed), 'primary', dirty), dirty && t('dirty')));
    }
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }));
        const translate = ctx.locale.bind(NS);
        const t = key => { const text = translate(key); return !text || text === key ? zh[key] : text; };
        const common = { locale: NS, inject: () => ({ t }) };
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({ ...common, name: 'plugins.bundle.config', key: NS },
          (props = {}) => props.view === 'summary' ? null : h(Panel, { t })));
        ctx.slots.inject('settings.section', () => ctx.slots.register({ ...common, name: 'settings.section', id: 'skywing', order: 65, label: () => t('nav') }, () => h(Panel, { t })));
      },
    };
  },
});

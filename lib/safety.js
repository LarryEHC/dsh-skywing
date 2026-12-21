const HIGH_RISK_LABEL_PATTERNS = [
  { category: 'delete', re: /\b(delete|remove|erase|purge|uninstall|format|empty\s+recycle|destroy|drop)\b|删除|彻底删除|清空回收站|卸载|格式化|注销|销毁/i },
  { category: 'send', re: /\b(send|post|publish|submit\s+order|tweet|broadcast)\b|发送|提交订单|立即发布|群发/i },
  { category: 'payment', re: /\b(pay|checkout|purchase|transfer|confirm\s+payment|wire|buy\s+now|place\s+order)\b|支付|付款|转账|确认付款|立即购买|结算|打款/i },
  { category: 'security', re: /\b(grant\s+admin|disable\s+firewall|turn\s+off\s+defender|factory\s+reset|change\s+password|revoke)\b|关闭防火墙|恢复出厂|修改密码|重置密码|关闭杀毒|授权管理/i },
];

const HIGH_RISK_KEY_CHORDS = [
  { category: 'delete', keys: ['Shift', 'Delete'], reason: 'Shift+Delete permanently deletes items' },
  { category: 'close', keys: ['Alt', 'F4'], reason: 'Alt+F4 closes the active application window' },
];

function normalizeKeyName(k) {
  const s = String(k || '').trim().toLowerCase();
  if (s === 'ctrl' || s === 'control') return 'control';
  if (s === 'del' || s === 'delete') return 'delete';
  if (s === 'alt' || s === 'menu') return 'alt';
  if (s === 'shift') return 'shift';
  if (s === 'enter' || s === 'return') return 'return';
  return s;
}

export function assessActionRisk(action, context = {}) {
  const mode = context.safetyMode || 'tiered';
  if (mode === 'unrestricted' || context.confirmHighRisk === false) {
    return { risk: 'low' };
  }
  if (mode === 'step-confirm') {
    return { risk: 'high', category: 'step-confirm', reason: `Step-confirm mode requires confirmation for ${action.type}` };
  }

  if (action.type === 'key' && Array.isArray(action.chord)) {
    const norm = new Set(action.chord.map(normalizeKeyName));
    for (const rule of HIGH_RISK_KEY_CHORDS) {
      if (rule.keys.every((k) => norm.has(normalizeKeyName(k)))) {
        return { risk: 'high', category: rule.category, reason: rule.reason };
      }
    }
    if (norm.has('control') && norm.has('return')) {
      const title = String(context.activeWindow?.title || '');
      if (/mail|outlook|gmail|wechat|微信|qq|telegram|slack|discord|飞书|钉钉/i.test(title)) {
        return {
          risk: 'high',
          category: 'send',
          reason: `Ctrl+Enter inside messaging/mail window "${title}" may send a message`,
        };
      }
    }
  }

  const uiaControls = Array.isArray(context.uiaControls) ? context.uiaControls : [];
  let targetLabel = '';
  if ((action.type === 'click' || action.type === 'text') && typeof action.som_id === 'number') {
    const ctrl = uiaControls.find((c) => c.somId === action.som_id);
    if (ctrl) targetLabel = `${ctrl.name} ${ctrl.automationId || ''}`.trim();
  }

  const combinedText = [targetLabel, action.reason || '', action.target || '', action.expected_effect || '']
    .filter(Boolean)
    .join(' ');

  if (action.type === 'click' || action.type === 'semantic' || action.type === 'text') {
    // Typing into a chat or message box is not sending. Only an Enter submit may send.
    const typingOnly = action.type === 'text' && action.submit !== true;
    for (const { category, re } of HIGH_RISK_LABEL_PATTERNS) {
      if (typingOnly && category === 'send') continue;
      if (re.test(combinedText)) {
        return {
          risk: 'high',
          category,
          reason: `High-risk (${category}) action targeting "${targetLabel || action.reason || action.target || action.type}"`,
        };
      }
    }
  }

  return { risk: 'low' };
}

export function inspectActionBatch(actions, context = {}) {
  for (let i = 0; i < actions.length; i++) {
    const res = assessActionRisk(actions[i], context);
    if (res.risk === 'high') {
      return {
        blocked: true,
        index: i,
        action: actions[i],
        category: res.category,
        reason: res.reason,
      };
    }
  }
  return { blocked: false };
}

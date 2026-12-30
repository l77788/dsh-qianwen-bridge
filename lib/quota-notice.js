/**
 * 识别千问把“额度/会员提示”当正常助手正文下发的情况，避免把这类提示当模型回答输出。
 * 判据参考 github.com/Johorion/magpie-qwenapp（src/quota-notice.mjs, MIT License,
 * Copyright (c) 2026 johorion）。只在文本较短且命中明确额度/会员话术时判定。
 */
const NOTICE_MAX_CHARS = 600
const QUOTA_HINT = /额度|用量|会员|恢复/
const QUOTA_PATTERNS = Object.freeze([
  /\{\{\s*membership[_a-z0-9]*\}\}/i,
  /累计用量[^。]{0,20}(?:达到|已达|超出)[^。]{0,8}额度上限/,
  /(?:体验)?额度已(?:达|耗尽|用完)[^。]{0,12}(?:上限|明天)/,
  /今日[^。]{0,6}额度已(?:达|耗尽)[^。]{0,12}上限/,
  /(?:订阅|开通)[^。]{0,10}千问\s*Go!?\s*会员[^。]{0,12}(?:额度|恢复)/,
])

export function hasQuotaHint(text) {
  return QUOTA_HINT.test(String(text ?? ''))
}

export function isQuotaNotice(text) {
  const value = String(text ?? '')
  if (!value || value.length > NOTICE_MAX_CHARS) return false
  if (!QUOTA_HINT.test(value)) return false
  return QUOTA_PATTERNS.some((pattern) => pattern.test(value))
}

export function quotaNoticeMessage(model) {
  return `千问账号额度已用尽${model ? `（${model}）` : ''}；这是上游额度/会员提示而不是模型回答。请等待额度恢复或更换账号。`
}

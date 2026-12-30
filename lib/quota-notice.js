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
  /累计用量[^。]{0,24}(?:达到|已达|超出)[^。]{0,12}(?:额度|积分)[^。]{0,4}上限/,
  /(?:5\s*小时|五小时)内[^。]{0,24}累计用量[^。]{0,24}(?:达到|已达|超出)[^。]{0,12}上限/,
  /(?:体验)?额度已(?:达|耗尽|用完)[^。]{0,12}(?:上限|明天)/,
  /今日[^。]{0,6}额度已(?:达|耗尽)[^。]{0,12}上限/,
  /(?:订阅|开通)[^。]{0,10}千问\s*Go!?\s*会员[^。]{0,12}(?:额度|恢复)/,
  /订阅千问\s*Go!\s*会员[^。]{0,30}(?:积分|恢复)/,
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

/**
 * 识别上游以结构化卡片（meta_data.multi_load）下发的会员/额度提示。
 * 2026-12 实测 above_quota_5h 会带 membership_payment_buttons_card 并伪装成正常 SSE 回答。
 */
export function quotaNoticeFromChunk(chunk) {
  for (const choice of Array.isArray(chunk?.choices) ? chunk.choices : []) {
    const message = choice?.message || choice?.delta || {}
    const multi = message?.meta_data?.multi_load
    if (!Array.isArray(multi)) continue
    for (const item of multi) {
      if (!item || typeof item !== 'object') continue
      const type = typeof item.type === 'string' ? item.type : ''
      const reason = typeof item?.content?.paywall_reason === 'string' ? item.content.paywall_reason : ''
      if (type === 'membership_payment_buttons_card' || /^above_quota/i.test(reason) || /quota/i.test(reason)) {
        return { type, reason, text: typeof message.content === 'string' ? message.content : '' }
      }
    }
  }
  return undefined
}

export function quotaNoticeMessage(model, noticeText) {
  const raw = String(noticeText ?? '')
  const time = /将在\s*([0-9]{1,2}:[0-9]{2})\s*(?:为你)?恢复/.exec(raw)?.[1]
  const fiveHour = /above_quota_5h|积分使用上限|5\s*小时内|五小时内/i.test(raw)
  if (fiveHour) {
    return `千问账号的 5 小时用量已达到上限${model ? `（${model}）` : ''}${time ? `，上游提示将在 ${time} 恢复` : ''}。这是上游额度提示而不是模型回答；请等待恢复后再试，或更换账号。`
  }
  return `千问账号额度已用尽${model ? `（${model}）` : ''}；这是上游额度/会员提示而不是模型回答。请等待额度恢复或更换账号。`
}

/**
 * 千问桌面端模型目录：内置实测快照 + 可从 /api/v1/agent/model/panel 拉取的最新目录覆盖。
 *
 * reasoningEffortList 的处理（2026-12 实测千问 5.5.3.357）：
 * 上游各家模型/版本的档位并不统一，且千问面板显示的中文档位名才是语义基准：
 *   - Qwen4-Max:              low(低) / high(高)            / xhigh(极高)
 *   - Qwen3.8-Max/Flash:      low(低) / medium(高)         / xhigh(极高)
 *   - Kimi / DeepSeek / GLM:  low(低) / high(高)           / max(极高)
 *   - MiniMax-M4:             low(低) / medium(中) / high(高) / xhigh(极高)
 * 这里统一归一为 DSH/pi-ai 的规范档位 id：low / medium / high / xhigh，
 * 同时保留每档真正要发给千问的 wire value，由 index.js 写入 pi-ai 的 thinkingLevelMap。
 */

const DEFAULT_CONTEXT_WINDOW = 1_000_000
const DEFAULT_MAX_TOKENS = 65_536

/** 构造内置档位：每项为 [规范 id, 千问上游 value, 千问显示标签, 是否默认?] */
function effortSet(items) {
  return items.map(([id, wire, label, isDefault]) => ({ id, wire, label, default: isDefault === true }))
}

const EFFORTS = Object.freeze({
  QWEN4: Object.freeze([['low', 'low', '低'], ['high', 'high', '高', true], ['xhigh', 'xhigh', '极高']]),
  QWEN38: Object.freeze([['low', 'low', '低'], ['high', 'medium', '高'], ['xhigh', 'xhigh', '极高', true]]),
  MINIMAX: Object.freeze([['low', 'low', '低'], ['medium', 'medium', '中'], ['high', 'high', '高'], ['xhigh', 'xhigh', '极高', true]]),
  KIMI_MAXDEFAULT: Object.freeze([['low', 'low', '低'], ['high', 'high', '高'], ['xhigh', 'max', '极高', true]]),
  KIMI_HIGHDEFAULT: Object.freeze([['low', 'low', '低'], ['high', 'high', '高', true], ['xhigh', 'max', '极高']]),
  DS_HIGHDEFAULT: Object.freeze([['low', 'low', '低'], ['high', 'high', '高', true], ['xhigh', 'max', '极高']]),
})

/** 来自本机千问 5.5.3 模型面板接口的真实快照（积分倍率与默认档位仅供参考）。 */
const BUILTIN_MODELS = Object.freeze([
  { id: 'qwen4-max', name: 'Qwen4-Max', vendor: '千问', reasoning: true, vision: true, priceFactor: 0.45, efforts: EFFORTS.QWEN4 },
  { id: 'qwen3.8-max', name: 'Qwen3.8-Max', vendor: '千问', reasoning: true, vision: true, priceFactor: 0.7, efforts: EFFORTS.QWEN38 },
  { id: 'qwen3.8-flash', name: 'Qwen3.8-Flash', vendor: '千问', reasoning: true, vision: true, priceFactor: 0.05, efforts: EFFORTS.QWEN38 },
  { id: 'MiniMax-M4', name: 'MiniMax-M4', vendor: 'MiniMax', reasoning: true, vision: true, priceFactor: 0.35, efforts: EFFORTS.MINIMAX },
  { id: 'kimi-k3.2-flash', name: 'Kimi-K3.2-Flash', vendor: 'Kimi', reasoning: true, vision: true, priceFactor: 0.11, efforts: EFFORTS.KIMI_MAXDEFAULT },
  { id: 'deepseek-v4.1-flash-1017', name: 'DeepSeek-V4.1-Flash', vendor: 'DeepSeek', reasoning: true, vision: true, priceFactor: 0.11, efforts: EFFORTS.DS_HIGHDEFAULT },
  { id: 'glm-5.4', name: 'GLM-5.4', vendor: 'GLM', reasoning: true, vision: true, priceFactor: 0.69, efforts: EFFORTS.DS_HIGHDEFAULT },
  { id: 'kimi-k3.1-pro', name: 'Kimi-K3.1-Pro', vendor: 'Kimi', reasoning: true, vision: true, priceFactor: 0.95, efforts: EFFORTS.KIMI_MAXDEFAULT },
  { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro', vendor: 'DeepSeek', reasoning: true, vision: false, priceFactor: 0.46, efforts: EFFORTS.DS_HIGHDEFAULT },
])

export function isQwenEntry(entry) {
  return /^qwen/i.test(String(entry.model || entry.id || '')) || entry.vendor === '千问'
}

function positiveInt(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback
}

function toModelInfo(entry) {
  const efforts = Array.isArray(entry.efforts) ? entry.efforts : []
  const defaultEffort = efforts.find((e) => e.default)?.id ?? (efforts.some((e) => e.id === 'high') ? 'high' : efforts[0]?.id)
  return {
    id: entry.id,
    name: entry.name || entry.id,
    reasoning: entry.reasoning !== false && efforts.length > 0,
    vision: Boolean(entry.vision),
    // 与参考桥接一致：pi-ai 的图片输入依赖 durable attachment service，provider 侧统一只声明 text。
    input: ['text'],
    contextWindow: positiveInt(entry.contextWindow, DEFAULT_CONTEXT_WINDOW),
    maxTokens: Math.min(positiveInt(entry.maxTokens, DEFAULT_MAX_TOKENS), 65_536),
    priceFactor: entry.priceFactor ?? 1,
    vendor: entry.vendor || '',
    efforts,
    defaultEffort,
  }
}

/** 把千问面板的 reasoningEffortList 归一成规范档位；保留 panel 原始 wire value。 */
export function normalizeEfforts(list) {
  if (!Array.isArray(list)) return []
  const out = []
  const seen = new Set()
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const wire = typeof raw.value === 'string' ? raw.value.trim() : ''
    if (!wire) continue
    const label = String(raw.label ?? raw.labelZhHant ?? raw.name ?? '').trim()
    let id
    if (/^低$/.test(label)) id = 'low'
    else if (/^中$/.test(label)) id = 'medium'
    else if (/^高$/.test(label)) id = 'high'
    else if (/^(极高|極高)$/.test(label)) id = 'xhigh'
    else if (wire === 'low') id = 'low'
    else if (wire === 'medium') id = 'medium'
    else if (wire === 'high') id = 'high'
    else if (wire === 'xhigh' || wire === 'max') id = 'xhigh'
    else continue
    if (seen.has(id)) continue
    seen.add(id)
    out.push({ id, wire, label, default: raw.isDefault === true })
  }
  // 按规范档位保序去重，保留首次出现的项。
  return out
}

export function builtinCatalog({ includeThirdPartyModels = true } = {}) {
  return BUILTIN_MODELS
    .filter((m) => includeThirdPartyModels || isQwenEntry(m))
    .map((m) => toModelInfo({ ...m, efforts: effortSet(m.efforts) }))
}

export function normalizePanel(panel, { includeThirdPartyModels = true } = {}) {
  const list = Array.isArray(panel) ? panel : Array.isArray(panel?.models) ? panel.models : []
  const out = []
  const seen = new Set()
  for (const m of list) {
    if (!m || typeof m !== 'object' || m.show === false) continue
    const id = typeof m.model === 'string' ? m.model : typeof m.id === 'string' ? m.id : undefined
    if (!id || seen.has(id)) continue
    if (!includeThirdPartyModels && !isQwenEntry(m)) continue
    seen.add(id)
    const coef = typeof m.coefficient === 'string' ? Number.parseFloat(m.coefficient) : undefined
    const efforts = m.deepThinking === false ? [] : normalizeEfforts(m.reasoningEffortList)
    out.push(toModelInfo({
      id,
      name: m.name || m.label || id,
      vendor: m.vendor || (isQwenEntry(m) ? '千问' : ''),
      reasoning: m.deepThinking !== false && efforts.length > 0,
      vision: m.multimodal === true,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      priceFactor: Number.isFinite(coef) ? coef : undefined,
      efforts,
    }))
  }
  return out
}

/**
 * Build pi-ai Model.thinkingLevelMap (canonical DSH id -> Qianwen wire value).
 * Unsupported non-xhigh levels must be explicitly null, otherwise pi-ai treats
 * every level except xhigh/max as supported by default.
 */
export function thinkingLevelMapOf(modelInfo) {
  const map = { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null }
  for (const e of modelInfo.efforts ?? []) {
    if (e && typeof e.id === 'string' && typeof e.wire === 'string' && e.wire) map[e.id] = e.wire
  }
  return map
}

export class QianwenCatalog {
  constructor(getOptions, logger) {
    this.getOptions = getOptions
    this.logger = logger
    this.models = builtinCatalog(getOptions())
    this.source = 'builtin'
    this.error = undefined
    this.fetchedAtMs = 0
  }

  current() {
    return this.models
  }

  setModels(models) {
    if (!Array.isArray(models) || models.length === 0) return false
    const sig = (list) => list.map((m) => `${m.id}:${m.name}:${m.contextWindow}:${m.maxTokens}:${(m.efforts || []).map((e) => `${e.id}>${e.wire}${e.default ? '*' : ''}`).join(',')}`).join('|')
    const changed = sig(models) !== sig(this.models)
    this.models = models
    this.source = 'live'
    this.fetchedAtMs = Date.now()
    this.error = undefined
    return changed
  }

  refreshBuiltin() {
    const next = builtinCatalog(this.getOptions())
    const sig = (list) => list.map((m) => m.id).join('|')
    if (this.source === 'builtin' && sig(next) !== sig(this.models)) {
      this.models = next
      return true
    }
    return false
  }

  /**
   * 立即按当前配置过滤已有目录。用于「配置已保存、但实时目录刷新失败」：
   * 此时 live 目录仍保留旧列表，至少要保证关闭第三方模型后它们不再出现在选择器里。
   */
  applyModelFilter({ includeThirdPartyModels = true } = {}) {
    if (includeThirdPartyModels) return false
    const next = this.models.filter((m) => isQwenEntry(m))
    if (next.length === 0 || next.length === this.models.length) return false
    this.models = next
    return true
  }

  fail(error) {
    this.error = error instanceof Error ? error.message : String(error)
  }

  reset() {
    this.models = builtinCatalog(this.getOptions())
    this.source = 'builtin'
    this.error = undefined
    this.fetchedAtMs = 0
  }
}

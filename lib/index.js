/**
 * dsh-qianwen-bridge v0.2：把本机已登录的「千问」桌面端（Qianwen，非千问办公）接入 DSH。
 *
 * 纯本地、脱客户端设计（参考 github.com/Johorion/magpie-qwenapp 的 WSG/HMAC 离线签名思路）：
 *   DSH 模型选择器（分组「千问桌面端」，provider id: qianwen）
 *        │ pi-ai openai-completions
 *        ▼
 *   本地回环 shim（127.0.0.1，随机 Bearer）
 *        │  1. 按需解密本机 qianwen_user_info 中的原生票据（DPAPI + WSG AES + Oscrypt）
 *        │  2. 纯 Node 算 sign（HMAC-SHA1）与 X-U-SIGN-WG（AES-128-CBC）
 *        ▼
 *   https://chat2.qianwen.com/v1/chat/completions（千问原生 OpenAI 兼容端点）
 *
 * 不启动/不连接 qianwen.exe，不需要调试端口、不加载官方 DLL、不读浏览器 DOM。
 */
import z from '@deepseek-ai/schemastery'
import { readFileSync } from 'node:fs'
import { createProvider } from '@earendil-works/pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { QianwenBridge } from './bridge.js'
import { QianwenCatalog, normalizePanel, thinkingLevelMapOf } from './catalog.js'
import { clearCredentialMemoryCache } from './credential.js'
import { createQianwenShim } from './shim.js'

export const name = 'llm-qianwen'
export const inject = ['llm']

const STREAM_IDLE_TIMEOUT_MS = 300_000
const POLL_INTERVAL_MS = 30_000

const REQUEST_IMAGE_BUDGETS = {
  maxRequestImageBytes: 20_971_520,
  maxRequestImages: 50,
  imageOffloadCountQuantum: 10,
  requestImageBudgetCount: 20,
  requestImagePixelBudget: 4_194_304,
  requestImageMaxBytes: 1_048_576,
  maxImageBytes: 1_048_576,
}

const INERT_AUTH = {
  credentials: {
    async read() {},
    async list() { return [] },
    async modify() {
      throw new Error('dsh-qianwen-bridge: qianwen route has no pi-ai credential lifecycle')
    },
    async delete() {},
  },
  authContext: {
    async env() {},
    async fileExists() { return false },
  },
}

const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

function readPluginVersion() {
  try {
    return String(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || '')
  } catch {
    return ''
  }
}

const PLUGIN_VERSION = readPluginVersion()

export const Config = z.object({
  userDataDir: z.string().default('').volatile().description('千问桌面端 userData 目录（留空使用 %LOCALAPPDATA%\\Qianwen\\User Data）'),
  includeThirdPartyModels: z.boolean().default(true).volatile().description('在模型选择器中包含千问面板里的第三方模型（DeepSeek / GLM / Kimi / MiniMax 等）'),
  refreshCatalogOnStart: z.boolean().default(true).volatile().description('启动时自动通过本机千问登录态拉取最新模型目录（失败时使用内置实测快照）'),
  showCreditsBadge: z.boolean().default(true).volatile().description('在输入框工具栏显示积分读数（仅在会话选中千问桌面端模型时出现）'),
  disabledModelIds: z.array(z.string()).default([]).volatile().description('在 DSH 模型选择器中停用的模型 id 列表（模型目录仍保留这些模型）'),
})

function configOf(refs) {
  return {
    userDataDir: refs.userDataDir?.get() ?? '',
    includeThirdPartyModels: refs.includeThirdPartyModels?.get() !== false,
    refreshCatalogOnStart: refs.refreshCatalogOnStart?.get() !== false,
    showCreditsBadge: refs.showCreditsBadge?.get() !== false,
    disabledModelIds: Array.isArray(refs.disabledModelIds?.get()) ? refs.disabledModelIds.get().filter((id) => typeof id === 'string') : [],
  }
}

function toPiModel(info, baseUrl, providerId) {
  const hasReasoningEffort = info.reasoning === true && Array.isArray(info.efforts) && info.efforts.length > 0
  return {
    id: info.id,
    name: info.name,
    api: 'openai-completions',
    provider: providerId,
    baseUrl,
    input: info.input,
    // 声明推理能力会让选择器出现推理等级控件；thinkingLevelMap 把 DSH 的规范档位
    // 映射到每个千问模型真实支持的 reasoning_effort 上游值。
    reasoning: hasReasoningEffort,
    ...(hasReasoningEffort ? { thinkingLevelMap: thinkingLevelMapOf(info) } : {}),
    cost: NO_COST,
    contextWindow: info.contextWindow,
    maxTokens: info.maxTokens,
    compat: { maxTokensField: 'max_tokens' },
  }
}

function createQianwenAdapter({ providerId, displayName, catalog, shim, config }) {
  const buildModels = () => {
    const baseUrl = `${shim.baseUrl()}/v1`
    const disabled = new Set(config().disabledModelIds)
    return catalog.current()
      .filter((info) => !disabled.has(info.id))
      .map((info) => toPiModel(info, baseUrl, providerId))
  }
  const provider = {
    ...createProvider({
      id: providerId,
      name: displayName,
      auth: {
        apiKey: {
          name: '千问桌面端本地 shim bearer',
          async resolve({ credential }) {
            const apiKey = credential?.key
            return apiKey === undefined || apiKey.length === 0
              ? undefined
              : { auth: { apiKey }, source: 'Qianwen' }
          },
        },
      },
      models: buildModels(),
      api: openAICompletionsApi(),
    }),
    getModels: () => buildModels(),
  }
  const profile = {
    provider: providerId,
    displayName,
    // 千问各模型共有且语义一致的默认档位是「高」；显式选择其他档位时由 options.reasoningEffort 覆盖。
    reasoning: 'high',
    streamIdleTimeoutMs: STREAM_IDLE_TIMEOUT_MS,
    retryPolicy: resolveRetryPolicy(undefined, 'dsh-qianwen-bridge retryPolicy'),
    configuredMaxTokens: new Map(),
    modelErrors: new Map(),
    ...REQUEST_IMAGE_BUDGETS,
    piProvider: provider,
  }
  const profiles = new Map([[providerId, profile]])
  return {
    adapter: new PiAiAdapter({
      profiles: () => profiles,
      auth: INERT_AUTH,
      resolveApiKey: async () => shim.token(),
    }),
  }
}

/**
 * 本地状态路由的准入回退：正常路径下 webServer 在调用 handler 之前已完成鉴权，
 * 并把认证后的 peer 作为第三个参数传入（WebRoute.handler 的 peer 参数）。
 * 仅当宿主没有提供 peer 时才回退到这里；不能只靠 Host/Origin/回环判断。
 * - 较新的 DSH 提供 connection.requestRejection(req)，优先使用；
 * - 当前 DSH 0.4.0-rc.2 提供同步的 connection.admit(...) -> { peer } | { rejection }，作为等价宿主认证；
 * - 两者都不可用或抛错时必须拒绝（fail closed）。
 */
async function routeRejection(connection, req) {
  if (!connection) return 503
  try {
    if (typeof connection.requestRejection === 'function') {
      const rejection = await connection.requestRejection(req)
      if (rejection === undefined || rejection === null || rejection === false) return undefined
      if (typeof rejection === 'number') return rejection
      if (typeof rejection === 'object') {
        if (Number.isInteger(rejection.status)) return rejection.status
        if (Number.isInteger(rejection.rejection)) return rejection.rejection
      }
      return 401
    }
    if (typeof connection.admit === 'function') {
      const admission = await connection.admit({ headers: req.headers, method: req.method, url: req.url, signal: req.signal })
      if (admission && typeof admission === 'object') {
        if ('peer' in admission && admission.peer) return undefined
        if (Number.isInteger(admission.rejection)) return admission.rejection
      }
      return 401
    }
    return 503
  } catch {
    return 503
  }
}

function writeJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/** 读取并解析受限大小的 JSON 请求体（仅用于本插件的配置保存路由）。 */
function readJsonBody(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let tooLarge = false
    req.on('data', (chunk) => {
      if (tooLarge) return
      size += chunk.length
      if (size > limit) {
        tooLarge = true
        chunks.length = 0
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (tooLarge) {
        const error = new Error('请求体过大')
        error.code = 'too-large'
        reject(error)
        return
      }
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        const parsed = text ? JSON.parse(text) : {}
        resolve(parsed)
      } catch {
        const error = new Error('请求体不是合法的 JSON')
        error.code = 'invalid-json'
        reject(error)
      }
    })
    req.on('error', (error) => reject(error))
  })
}

/** 校验并归一化本插件允许通过界面修改的配置项。 */
function sanitizeConfigPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('配置必须是 JSON 对象')
  const out = {}
  if (Object.prototype.hasOwnProperty.call(patch, 'userDataDir')) {
    if (typeof patch.userDataDir !== 'string') throw new Error('userDataDir 必须是字符串')
    const value = patch.userDataDir.trim()
    if (value.length > 1024 || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('userDataDir 包含不支持的字符')
    out.userDataDir = value
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'includeThirdPartyModels')) {
    if (typeof patch.includeThirdPartyModels !== 'boolean') throw new Error('includeThirdPartyModels 必须是布尔值')
    out.includeThirdPartyModels = patch.includeThirdPartyModels
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'refreshCatalogOnStart')) {
    if (typeof patch.refreshCatalogOnStart !== 'boolean') throw new Error('refreshCatalogOnStart 必须是布尔值')
    out.refreshCatalogOnStart = patch.refreshCatalogOnStart
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'showCreditsBadge')) {
    if (typeof patch.showCreditsBadge !== 'boolean') throw new Error('showCreditsBadge 必须是布尔值')
    out.showCreditsBadge = patch.showCreditsBadge
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'disabledModelIds')) {
    if (!Array.isArray(patch.disabledModelIds)) throw new Error('disabledModelIds 必须是字符串数组')
    if (patch.disabledModelIds.length > 512) throw new Error('disabledModelIds 数量过多')
    const ids = []
    const seen = new Set()
    for (const value of patch.disabledModelIds) {
      if (typeof value !== 'string' || value.length === 0 || value.length > 128) throw new Error('disabledModelIds 包含无效的模型 id')
      if (!seen.has(value)) { seen.add(value); ids.push(value) }
    }
    out.disabledModelIds = ids
  }
  if (Object.keys(out).length === 0) throw new Error('没有可更新的配置项')
  return out
}

function resolveConfigEntry(ctx, editor) {
  const direct = ctx.fiber?.entry
  if (direct) return direct
  const entries = typeof editor.entries === 'function' ? editor.entries() : []
  return entries.find((entry) =>
    entry?.id === 'include:llm-qianwen'
    || entry?.options?.id === 'llm-qianwen'
    || entry?.options?.name === 'dsh-qianwen-bridge'
    || entry?.name === 'dsh-qianwen-bridge')
}

export async function apply(ctx, refs) {
  const config = () => configOf(refs)
  const logger = ctx.logger
  const bridge = new QianwenBridge({ config, logger })
  const catalog = new QianwenCatalog(() => ({ includeThirdPartyModels: config().includeThirdPartyModels }), logger)
  const providerId = 'qianwen'
  const displayName = '千问桌面端'

  const shim = createQianwenShim({ bridge, catalog, getConfig: config, logger })
  await shim.ready

  const doRefreshCatalog = async () => {
    catalog.refreshBuiltin()
    try {
      const res = await bridge.signedFetch({
        endpoint: 'panel',
        timeoutMs: 20_000,
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || body.success === false) {
        throw new Error(`模型目录接口不可用：${body.errorMsg || `HTTP ${String(res.status)}`}`)
      }
      const models = normalizePanel(body?.data?.models ?? body?.data ?? [], {
        includeThirdPartyModels: config().includeThirdPartyModels,
      })
      const changed = catalog.setModels(models)
      if (changed) ctx.emit('llm/adapters-updated')
      return { ok: true, count: catalog.current().length, changed }
    } catch (error) {
      catalog.fail(error)
      let changed = false
      // 拉取失败退回内置实测快照（若尚未拿到 live 目录）。
      if (catalog.source !== 'live') {
        catalog.reset()
        changed = true
      }
      // live 目录保留旧列表时也要让「关闭第三方模型」立刻生效。
      if (catalog.applyModelFilter({ includeThirdPartyModels: config().includeThirdPartyModels })) changed = true
      if (changed) ctx.emit('llm/adapters-updated')
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
  // 目录刷新（包括保存配置后的刷新）串行执行：后一次调用一定在前一次结束后再按最新配置拉取。
  let refreshQueue = Promise.resolve()
  const refreshCatalog = () => {
    const run = refreshQueue.then(() => doRefreshCatalog())
    refreshQueue = run.then(() => undefined, () => undefined)
    return run
  }

  const adapterBundle = createQianwenAdapter({ providerId, displayName, catalog, shim, config })

  ctx.inject(['webServer', 'connection'], (webCtx) => {
    const routes = [
      {
        path: '/plugins/dsh-qianwen-bridge/status',
        handle: async (_req, res) => {
          writeJson(res, 200, {
            ...bridge.status(),
            version: PLUGIN_VERSION,
            registered: true,
            clientRequired: false,
            debugPortRequired: false,
            catalogSource: catalog.source,
            catalogError: catalog.error,
            catalogCount: catalog.current().length,
            catalogFetchedAtMs: catalog.fetchedAtMs || null,
            config: config(),
            configEditable: typeof ctx.get('configEditor')?.edit === 'function',
            models: catalog.current().map((m) => ({ id: m.id, name: m.name, vendor: m.vendor, reasoning: m.reasoning, vision: m.vision, defaultEffort: m.defaultEffort, contextWindow: m.contextWindow, maxTokens: m.maxTokens, efforts: (m.efforts || []).map((e) => ({ id: e.id, label: e.label, wire: e.wire, default: e.default })) })),
            usageNote: '纯本地离线签名：千问桌面端无需运行，不占用调试端口。更改账号后在千问中重新登录即可，本插件会自动重读本机账号文件。',
          })
        },
      },
      {
        path: '/plugins/dsh-qianwen-bridge/config',
        methods: ['POST'],
        handle: async (req, res) => {
          let patch
          try {
            patch = await readJsonBody(req)
          } catch (error) {
            writeJson(res, error?.code === 'too-large' ? 413 : 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
            return
          }
          let updates
          try {
            updates = sanitizeConfigPatch(patch)
          } catch (error) {
            writeJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
            return
          }
          const editor = ctx.get('configEditor')
          if (!editor || typeof editor.edit !== 'function') {
            writeJson(res, 503, { ok: false, error: '当前 DSH 环境不支持保存插件配置（缺少 configEditor）' })
            return
          }
          const entry = resolveConfigEntry(ctx, editor)
          if (!entry) {
            writeJson(res, 503, { ok: false, error: '找不到千问插件的配置项' })
            return
          }
          try {
            await editor.edit(entry, (current) => ({ ...current, ...updates }))
          } catch (error) {
            writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
            return
          }
          try { bridge.reloadCredential() } catch {}
          // 配置项是 volatile 的：保存后立即重新读取目录，使第三方模型过滤等设置马上生效。
          const refresh = await refreshCatalog()
          // 即使目录没变，停用/启用某个模型或显示开关也可能变了：通知适配器重建模型快照。
          ctx.emit('llm/adapters-updated')
          writeJson(res, 200, { ok: true, config: config(), refresh })
        },
      },
      {
        path: '/plugins/dsh-qianwen-bridge/refresh',
        handle: async (_req, res) => {
          try {
            bridge.reloadCredential()
            const r = await refreshCatalog()
            writeJson(res, 200, { ...bridge.status(), refresh: r })
          } catch (error) {
            writeJson(res, 200, { ...bridge.status(), refreshError: error instanceof Error ? error.message : String(error) })
          }
        },
      },
      {
        path: '/plugins/dsh-qianwen-bridge/balance',
        handle: async (req, res) => {
          const force = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('force') === '1'
          try {
            const balance = await bridge.readBalance(force)
            writeJson(res, 200, { ...balance, showCreditsBadge: config().showCreditsBadge !== false })
          } catch (error) {
            writeJson(res, 200, { error: error instanceof Error ? error.message : String(error) })
          }
        },
      },
    ]
    for (const route of routes) {
      ctx.effect(() => {
        const allowedMethods = Array.isArray(route.methods) ? route.methods : ['GET']
        const dispose = webCtx.webServer.register({
          kind: 'exact',
          path: route.path,
          auth: 'required',
          handler: (req, res, peer) => {
            void (async () => {
              if (!allowedMethods.includes(req.method)) {
                res.setHeader('Allow', allowedMethods.join(', '))
                writeJson(res, 405, { error: 'method-not-allowed' })
                return
              }
              // DSH webServer 已对 auth:'required' 的路由完成登录态鉴权，并把 peer 传进来。
              // 只在宿主没有提供 peer 时回退到手工检查（旧版或非标准宿主）。
              if (peer === undefined) {
                const rejected = await routeRejection(webCtx.connection, req)
                if (rejected !== undefined) {
                  writeJson(res, rejected, { error: rejected === 503 ? 'host-authentication-unavailable' : 'forbidden' })
                  return
                }
              }
              await route.handle(req, res)
            })().catch((error) => {
              if (!res.headersSent) {
                writeJson(res, 200, { error: error instanceof Error ? error.message : String(error) })
              } else if (!res.writableEnded) {
                res.end()
              }
            })
          },
        })
        return () => { dispose() }
      }, `dsh-qianwen-bridge: route ${route.path}`)
    }
    void webCtx
  })

  try {
    const release = ctx.llm.registerAdapter([providerId], adapterBundle.adapter)
    ctx.effect(() => () => {
      try { release() } catch {}
      void shim.close()
      clearCredentialMemoryCache()
    }, 'dsh-qianwen-bridge: teardown')
  } catch (error) {
    logger?.error?.('dsh-qianwen-bridge: provider registration failed', error)
    await shim.close()
    return
  }

  // 启动时若本机存在千问原生账号凭据，静默拉取一次最新模型目录；不启动任何客户端进程。
  if (config().refreshCatalogOnStart && bridge.credential(false)) {
    void refreshCatalog().catch(() => {})
  }

  const timer = setInterval(() => {
    if (catalog.refreshBuiltin()) ctx.emit('llm/adapters-updated')
  }, POLL_INTERVAL_MS)
  timer.unref?.()
  ctx.effect(() => () => clearInterval(timer), 'dsh-qianwen-bridge: poll timer')
}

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
import { createProvider } from '@earendil-works/pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { QianwenBridge } from './bridge.js'
import { QianwenCatalog, normalizePanel, thinkingLevelMapOf } from './catalog.js'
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

export const Config = z.object({
  userDataDir: z.string().default('').volatile().description('千问桌面端 userData 目录（留空使用 %LOCALAPPDATA%\\Qianwen\\User Data）'),
  includeThirdPartyModels: z.boolean().default(true).volatile().description('在模型选择器中包含千问面板里的第三方模型（DeepSeek / GLM / Kimi / MiniMax 等）'),
  refreshCatalogOnStart: z.boolean().default(true).volatile().description('启动时自动通过本机千问登录态拉取最新模型目录（失败时使用内置实测快照）'),
})

function configOf(refs) {
  return {
    userDataDir: refs.userDataDir?.get() ?? '',
    includeThirdPartyModels: refs.includeThirdPartyModels?.get() !== false,
    refreshCatalogOnStart: refs.refreshCatalogOnStart?.get() !== false,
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

function createQianwenAdapter({ providerId, displayName, catalog, shim }) {
  const buildModels = () => {
    const baseUrl = `${shim.baseUrl()}/v1`
    return catalog.current().map((info) => toPiModel(info, baseUrl, providerId))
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
 * 本地状态路由的准入：必须经过 DSH 宿主登录态鉴权，不能只靠 Host/Origin/回环判断。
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

export async function apply(ctx, refs) {
  const config = () => configOf(refs)
  const logger = ctx.logger
  const bridge = new QianwenBridge({ config, logger })
  const catalog = new QianwenCatalog(() => ({ includeThirdPartyModels: config().includeThirdPartyModels }), logger)
  const providerId = 'qianwen'
  const displayName = '千问桌面端'

  const shim = createQianwenShim({ bridge, catalog, getConfig: config, logger })
  await shim.ready

  const refreshCatalog = async () => {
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
      // 拉取失败退回内置实测快照（若尚未拿到 live 目录）。
      if (catalog.source !== 'live') {
        catalog.reset()
        ctx.emit('llm/adapters-updated')
      }
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  const adapterBundle = createQianwenAdapter({ providerId, displayName, catalog, shim })

  ctx.inject(['webServer', 'connection'], (webCtx) => {
    const routes = [
      {
        path: '/plugins/dsh-qianwen-bridge/status',
        handle: async (_req, res) => {
          writeJson(res, 200, {
            ...bridge.status(),
            registered: true,
            clientRequired: false,
            debugPortRequired: false,
            catalogSource: catalog.source,
            catalogError: catalog.error,
            catalogCount: catalog.current().length,
            models: catalog.current().map((m) => ({ id: m.id, name: m.name, reasoning: m.reasoning, defaultEffort: m.defaultEffort, efforts: (m.efforts || []).map((e) => ({ id: e.id, label: e.label, wire: e.wire })) })),
            usageNote: '纯本地离线签名：千问桌面端无需运行，不占用调试端口。更改账号后在千问中重新登录即可，本插件会自动重读本机账号文件。',
          })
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
            writeJson(res, 200, balance)
          } catch (error) {
            writeJson(res, 200, { error: error instanceof Error ? error.message : String(error) })
          }
        },
      },
    ]
    for (const route of routes) {
      ctx.effect(() => {
        const dispose = webCtx.webServer.register({
          kind: 'exact',
          path: route.path,
          auth: 'required',
          handler: (req, res) => {
            void (async () => {
              if (req.method !== 'GET') {
                writeJson(res, 405, { error: 'method-not-allowed' })
                return
              }
              const rejected = await routeRejection(webCtx.connection, req)
              if (rejected !== undefined) {
                writeJson(res, rejected, { error: rejected === 503 ? 'host-authentication-unavailable' : 'forbidden' })
                return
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

/**
 * 千问纯本地桥接运行时（脱客户端版）。
 *
 * 不启动、不连接千问进程，也不需要调试端口：
 * - 按需读取/解密本机千问原生账号文件（qianwen_user_info）中的登录票据；
 * - 用纯 JS 在 Node 内完成 WSG 签名（HMAC-SHA1）与 X-U-SIGN-WG 生成（AES-128-CBC）；
 * - 直接把签名后的请求发往千问官方 HTTPS 端点，SSE 流不经过浏览器或中间代理。
 *
 * 签名算法与读取边界参考 github.com/Johorion/magpie-qwenapp（MIT License）。
 */
import crypto from 'node:crypto'
import { readNativeCredential, nativeChatHeaders } from './credential.js'
import { officialWsgSign, buildChat2ValueToSign } from './wsg.js'

const QWEN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36 TONGYI_DESKTOP/5.5.3.357'
const BALANCE_TTL_MS = 30_000

/** 固定 HTTPS 端点白名单：不接受外部任意 URL，不跟随重定向。 */
export const ENDPOINTS = Object.freeze({
  chat: Object.freeze({ origin: 'https://chat2.qianwen.com', pathname: '/v1/chat/completions', method: 'POST' }),
  panel: Object.freeze({ origin: 'https://qwen-agent-api.qianwen.com', pathname: '/api/v1/agent/model/panel', method: 'GET' }),
  credits: Object.freeze({ origin: 'https://member.qianwen.com', pathname: '/api/entitlement/credits/query', method: 'GET' }),
})

export class BridgeError extends Error {
  constructor(message, code) {
    super(message)
    this.name = 'BridgeError'
    this.code = code || 'bridge_error'
  }
}

function assertEndpoint(input) {
  const ep = typeof input === 'string' ? ENDPOINTS[input] : undefined
  if (!ep) throw new BridgeError('不在固定白名单内的千问端点', 'invalid-endpoint')
  return ep
}

function buildNativeChatUrl(native, bodyText, ch) {
  const params = {
    biz_id: 'ai_qwen',
    pr: 'qwen',
    fr: 'win',
    device: 'pc',
    chat_client: 'h5',
    sign_type: '2',
    uc_param_str: 'utmtpcsnnnvebipfdnprfrtqla',
    ...(ch !== undefined && ch !== null && String(ch).trim() ? { ch: String(ch).trim() } : {}),
  }
  const reserved = new Set([...Object.keys(params), 'sign', 'nonce', 'timestamp'])
  const empiricalOrder = ['bi', 'la', 'mt', 'pf', 'tq', 'ut', 've', 'pc', 'sn', 'nn', 'dn']
  const uc = native.ucParams || {}
  for (const key of empiricalOrder) {
    params[key] = !reserved.has(key) && typeof uc[key] === 'string' ? uc[key] : ''
  }
  params.nonce = crypto.randomBytes(8).toString('hex')
  params.timestamp = String(Date.now())
  const valueToSign = buildChat2ValueToSign({ pathname: '/v1/chat/completions', query: params, bodyText })
  const sign = officialWsgSign(valueToSign)
  const wire = Object.entries(params)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&')
  return `https://chat2.qianwen.com/v1/chat/completions?${wire}&sign=${sign}`
}

function buildSignedGetUrl(ep, extraQuery = {}) {
  const params = {
    biz_id: 'ai_qwen',
    pr: 'qwen',
    fr: 'win',
    device: 'pc',
    chat_client: 'h5',
    sign_type: '2',
  }
  for (const [key, value] of Object.entries(extraQuery)) {
    if (key !== 'sign' && value !== undefined && value !== null) params[key] = String(value)
  }
  params.nonce = crypto.randomBytes(8).toString('hex')
  params.timestamp = String(Date.now())
  const valueToSign = buildChat2ValueToSign({ method: 'GET', pathname: ep.pathname, query: params, bodyText: '' })
  params.sign = officialWsgSign(valueToSign)
  const wire = Object.entries(params)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&')
  return `${ep.origin}${ep.pathname}?${wire}`
}

export class QianwenBridge {
  constructor({ config, logger }) {
    this.getConfig = config
    this.logger = logger
    this.cachedCredential = null
    this.balanceCache = null
    this.balanceAtMs = 0
    this.lastError = ''
  }

  credential(forceReload = false) {
    try {
      const next = readNativeCredential(this.getConfig().userDataDir, {
        forceReload,
        cached: this.cachedCredential,
      })
      if (next) this.cachedCredential = next
      else if (forceReload) this.cachedCredential = null
      return next
    } catch {
      return null
    }
  }

  /** 主动丢弃内存缓存的解密结果并重读本机账号文件（用于刷新目录/状态）。 */
  reloadCredential() {
    this.cachedCredential = null
    return this.credential(true)
  }

  /** 发送带签名的官方请求；401/403 时重读本机凭据与刷新票据并重试一次。 */
  async signedFetch({ endpoint, method, bodyText, extraQuery = {}, accept = 'application/json', signal, timeoutMs = 180_000 }) {
    const ep = assertEndpoint(endpoint)
    const verb = method || ep.method
    let lastError
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const cred = attempt === 0 ? this.credential(false) : this.reloadCredential()
        if (!cred) {
          throw new BridgeError('未找到可用的千问桌面端登录凭据。请先在本机「千问」客户端登录一次（无需保持运行），然后重试。', 'not-signed-in')
        }
        const native = cred.native
        const url = endpoint === 'chat'
          ? buildNativeChatUrl(native, bodyText ?? '', extraQuery?.ch)
          : buildSignedGetUrl(ep, extraQuery)
        const headers = {
          ...nativeChatHeaders(native),
          'user-agent': QWEN_UA,
          accept,
        }
        const signals = [AbortSignal.timeout(timeoutMs)]
        if (signal) signals.push(signal)
        const response = await fetch(url, {
          method: verb,
          headers,
          body: verb === 'GET' ? undefined : bodyText,
          redirect: 'error',
          signal: signals.length === 1 ? signals[0] : AbortSignal.any(signals),
        })
        if ((response.status === 401 || response.status === 403) && attempt === 0) {
          try { await response.body?.cancel() } catch {}
          lastError = new BridgeError(`千问接口返回 HTTP ${String(response.status)}，已重读本机凭据重试`, 'auth-retry')
          continue
        }
        this.lastError = ''
        return response
      } catch (error) {
        lastError = error
        if (error instanceof BridgeError && error.code === 'not-signed-in') throw error
        if (signal?.aborted) throw error
        this.logger?.warn?.('dsh-qianwen-bridge: 请求失败', error instanceof Error ? error.message : String(error))
      }
    }
    throw lastError instanceof Error ? lastError : new BridgeError(String(lastError), 'request-failed')
  }

  async readBalance(force = false) {
    if (!force && this.balanceCache && Date.now() - this.balanceAtMs < BALANCE_TTL_MS) {
      return this.balanceCache
    }
    const res = await this.signedFetch({ endpoint: 'credits', signal: undefined, timeoutMs: 20_000 })
    const body = await res.json().catch(() => ({}))
    if (!res.ok || body.success === false) {
      const notLogin = body.errorCode === 'NOT_LOGIN' || /not.?login|未登录/i.test(String(body.errorMsg || ''))
      throw new BridgeError(`读取千问积分失败：${body.errorMsg || `HTTP ${String(res.status)}`}`, notLogin ? 'not-signed-in' : 'balance-failed')
    }
    const data = body.data || {}
    const remaining = typeof data.totalBalance === 'number' ? data.totalBalance : undefined
    if (remaining === undefined) throw new BridgeError('千问积分接口未返回 totalBalance', 'balance-unavailable')
    const fiveHour = Array.isArray(data.scopes) ? data.scopes.find((s) => s.scope === '5H') : undefined
    const weekly = Array.isArray(data.scopes) ? data.scopes.find((s) => s.scope === 'WEEKLY') : undefined
    const result = {
      quota: { remaining, exceeded: data.creditsRemain === false },
      plan: { name: '千问积分' },
      fiveHour: fiveHour ? { remaining: fiveHour.freqBalance, total: fiveHour.freqTotal } : undefined,
      weekly: weekly ? { remaining: weekly.freqBalance, total: weekly.freqTotal } : undefined,
      fetchedAtMs: Date.now(),
    }
    this.balanceCache = result
    this.balanceAtMs = Date.now()
    return result
  }

  status() {
    const cfg = this.getConfig()
    const cred = this.credential(false)
    return {
      providerId: 'qianwen',
      displayName: '千问桌面端',
      signedIn: Boolean(cred),
      userId: cred?.native?.uId || '',
      nickname: cred?.native?.nickname || '',
      userDataDir: cred?.userDataDir || (cfg.userDataDir || ''),
      credentialFileReadAtMs: cred?.readAtMs || null,
      clientRequired: false,
      debugPortRequired: false,
      error: this.lastError || undefined,
    }
  }
}

/**
 * 本地回环 OpenAI 兼容服务：
 * DSH（pi-ai openai-completions） -> http://127.0.0.1:<随机端口>/v1/chat/completions
 *   -> 纯 Node 本地签名（WSG HMAC-SHA1 + X-U-SIGN-WG AES）+ 本机原生票据
 *   -> https://chat2.qianwen.com/v1/chat/completions
 *
 * 上游本身返回 OpenAI 兼容 SSE，这里做两件事：
 * 1) 注入会话级 chat2 字段（session_id / query_id / request_id 等）；
 * 2) 将上游自定义的字符串 "finish_reason": "null" 规范为 JSON null，并按 OpenAI SSE 帧重写。
 */
import http from 'node:http'
import crypto from 'node:crypto'
import { isQuotaNotice, hasQuotaHint, quotaNoticeMessage, quotaNoticeFromChunk } from './quota-notice.js'

const MAX_REQUEST_BYTES = 64 * 1024 * 1024

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_REQUEST_BYTES) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function writeJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function writeOpenAiError(res, status, message, type = 'invalid_request_error', code = null) {
  if (res.headersSent || res.writableEnded) {
    try { res.end() } catch {}
    return
  }
  writeJson(res, status, { error: { message, type, code, param: null } })
}

function describeUpstream(text) {
  const trimmed = text.trim()
  if (!trimmed) return 'upstream returned an empty error body'
  try {
    const parsed = JSON.parse(trimmed)
    const message = parsed?.error?.message ?? parsed?.error_msg ?? parsed?.msg ?? parsed?.message ?? parsed?.error?.code
    if (typeof message === 'string' && message.length > 0) return message
  } catch {}
  return trimmed.slice(0, 400)
}

function mapUpstreamStatus(status, message) {
  if (status === 401 || status === 403) return 401
  if (status === 402) return 402
  if (status === 429) {
    return /额度|积分不足|quota|insufficient|balance/i.test(message) ? 402 : 429
  }
  if (status === 404) return 404
  if (status >= 500) return 502
  return status || 502
}

/** 读取上游响应为结构化对象流（SSE data JSON 或单个 JSON）。 */
async function* iterateUpstream(response) {
  const contentType = String(response.headers.get('content-type') || '')
  if (!contentType.includes('text/event-stream')) {
    const text = await response.text()
    if (text.trim()) yield JSON.parse(text)
    yield '[DONE]'
    return
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let lineBuf = ''
  let eventData = []

  const flushEvent = function* () {
    if (eventData.length === 0) return
    const payload = eventData.join('\n').trim()
    eventData = []
    if (!payload) return
    if (payload === '[DONE]') {
      yield '[DONE]'
      return
    }
    try {
      yield JSON.parse(payload)
    } catch {
      // 忽略非 JSON 心跳行。
    }
  }

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      lineBuf += decoder.decode(value, { stream: true })
      // 兼容 \n\n 与 \r\n\r\n 分隔
      let idx
      while ((idx = lineBuf.indexOf('\n')) !== -1) {
        const line = lineBuf.slice(0, idx).replace(/\r$/, '')
        lineBuf = lineBuf.slice(idx + 1)
        if (line === '') {
          yield* flushEvent()
          continue
        }
        if (line.startsWith(':')) continue
        if (line.startsWith('data:')) eventData.push(line.slice(5).replace(/^ /, ''))
      }
    }
    if (lineBuf.trim()) {
      const line = lineBuf.replace(/\r$/, '')
      if (line.startsWith('data:')) eventData.push(line.slice(5).replace(/^ /, ''))
    }
    yield* flushEvent()
  } finally {
    try { reader.releaseLock() } catch {}
  }
}

function normalizeChunk(chunk) {
  if (!chunk || typeof chunk !== 'object') return null
  const choices = Array.isArray(chunk.choices) ? chunk.choices : []
  for (const c of choices) {
    if (!c || typeof c !== 'object') continue
    if (c.finish_reason === 'null' || c.finish_reason === '' || c.finish_reason === undefined) {
      c.finish_reason = null
    }
  }
  // 上游把部分业务错误放在 error_code 非 0 的 JSON 里，转成 OpenAI SSE error 让客户端抛出。
  if (typeof chunk.error_code === 'number' && chunk.error_code !== 0) {
    return {
      __error: {
        message: String(chunk.error_msg || `千问上游错误码 ${String(chunk.error_code)}`),
        type: 'upstream_error',
        code: chunk.error_code,
      },
    }
  }
  return chunk
}

function mergeUsage(acc, usage) {
  if (usage && typeof usage === 'object') return usage
  return acc
}

function extractDeltaParts(choice, state) {
  const delta = choice?.delta || choice?.message || {}
  if (typeof delta.content === 'string' && delta.content) {
    state.content += delta.content
  }
  const reasoning = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : typeof delta.reasoning === 'string' ? delta.reasoning : ''
  if (reasoning) state.reasoning += reasoning
  if (Array.isArray(delta.tool_calls)) {
    for (const tc of delta.tool_calls) {
      const idx = typeof tc?.index === 'number' ? tc.index : 0
      let slot = state.toolCalls.get(idx)
      if (!slot) {
        slot = { id: '', type: 'function', function: { name: '', arguments: '' } }
        state.toolCalls.set(idx, slot)
      }
      if (tc.id && !slot.id) slot.id = tc.id
      if (tc.type) slot.type = tc.type
      if (tc.function?.name && !slot.function.name) slot.function.name = tc.function.name
      if (typeof tc.function?.arguments === 'string') slot.function.arguments += tc.function.arguments
    }
  }
}

function stateToMessage(state) {
  const toolCalls = [...state.toolCalls.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, slot]) => ({
      id: slot.id || `call_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`,
      type: 'function',
      function: slot.function,
    }))
  const message = {
    role: 'assistant',
    content: state.content || (toolCalls.length ? null : ''),
  }
  if (state.reasoning) message.reasoning_content = state.reasoning
  if (toolCalls.length) message.tool_calls = toolCalls
  const finishReason = state.finishReason || (toolCalls.length ? 'tool_calls' : 'stop')
  return { message, finishReason, toolCalls }
}

const PASS_FIELDS = [
  'messages',
  'tools',
  'tool_choice',
  'temperature',
  'top_p',
  'max_tokens',
  'presence_penalty',
  'frequency_penalty',
  'stop',
  'response_format',
  'parallel_tool_calls',
  'user',
  'reasoning_effort',
]

export function createQianwenShim({ bridge, catalog, getConfig, logger }) {
  const token = crypto.randomBytes(32).toString('base64url')
  const sessionId = crypto.randomUUID()
  let port = 0

  const handleChat = async (req, res) => {
    let payload
    try {
      payload = JSON.parse((await readBody(req)).toString('utf8'))
    } catch (error) {
      writeOpenAiError(res, 400, `invalid request body: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.messages)) {
      writeOpenAiError(res, 400, 'messages must be an array')
      return
    }
    const clientStream = payload.stream === true
    const body = { model: payload.model, stream: true }
    for (const k of PASS_FIELDS) if (payload[k] !== undefined) body[k] = payload[k]
    body.stream_options = payload.stream_options && typeof payload.stream_options === 'object'
      ? { ...payload.stream_options, include_usage: true }
      : { include_usage: true }

    // 千问原生 cowork /v1/chat/completions 会话上下文字段（与 magpie-qwenapp 的 native 路由一致）
    const compact = (value) => String(value).replaceAll('-', '')
    body.session_id = sessionId.replaceAll('-', '')
    body.query_id = compact(crypto.randomUUID())
    body.request_id = compact(crypto.randomUUID())
    body.job_id = ''
    body.task_id = ''
    body.scene = 'chat'
    body.pr = 'qwen'
    body.fr = 'win'
    body.turn_id = '1'
    body.store = false
    body.enable_thinking = true

    const abort = new AbortController()
    res.on('close', () => {
      if (!res.writableEnded) abort.abort()
    })

    let upstream
    try {
      upstream = await bridge.signedFetch({
        endpoint: 'chat',
        method: 'POST',
        bodyText: JSON.stringify(body),
        accept: 'text/event-stream',
        signal: abort.signal,
        timeoutMs: 600_000,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const code = error?.code
      logger?.warn?.(`dsh-qianwen-bridge: 桥接不可用 — ${message}`)
      if (code === 'not-signed-in') {
        writeOpenAiError(res, 401, message, 'authentication_error')
      } else {
        writeOpenAiError(res, 502, `千问桥接请求失败：${message}`, 'upstream_error')
      }
      return
    }

    if (!upstream.ok) {
      const text = await upstream.text().catch(() => '')
      const message = describeUpstream(text)
      const status = mapUpstreamStatus(upstream.status, message)
      const type = status === 402 ? 'insufficient_quota' : status === 401 ? 'authentication_error' : status === 429 ? 'rate_limit_error' : 'upstream_error'
      logger?.warn?.(`dsh-qianwen-bridge: 上游 ${String(upstream.status)} — ${message}`)
      writeOpenAiError(res, status, message, type, status === 402 ? 'insufficient_quota' : null)
      return
    }

    if (!clientStream) {
      const state = { content: '', reasoning: '', toolCalls: new Map(), finishReason: undefined, usage: undefined, id: undefined, created: Math.floor(Date.now() / 1000), model: payload.model }
      let quotaDetail = ''
      try {
        for await (const item of iterateUpstream(upstream)) {
          if (item === '[DONE]') break
          const chunk = normalizeChunk(item)
          if (!chunk) continue
          if (chunk.__error) {
            writeOpenAiError(res, 502, chunk.__error.message, chunk.__error.type, String(chunk.__error.code ?? ''))
            return
          }
          const card = quotaNoticeFromChunk(chunk)
          if (card) quotaDetail = `${card.text} ${card.reason}`
          if (chunk.id) state.id ||= chunk.id
          if (chunk.model) state.model = chunk.model
          if (chunk.usage) state.usage = mergeUsage(state.usage, chunk.usage)
          for (const c of chunk.choices || []) {
            extractDeltaParts(c, state)
            if (c.finish_reason && c.finish_reason !== 'null') state.finishReason = c.finish_reason
          }
          // 非流式上游 JSON 直接返回时可能没有 delta 结构，上面 extractDeltaParts 已兼容 message。
        }
      } catch (error) {
        writeOpenAiError(res, 502, `上游读取中断：${error instanceof Error ? error.message : String(error)}`, 'upstream_error')
        return
      }
      if (quotaDetail || isQuotaNotice(state.content)) {
        writeOpenAiError(res, 429, quotaNoticeMessage(payload.model, quotaDetail || state.content), 'rate_limit_error', 'insufficient_quota')
        return
      }
      const { message, finishReason } = stateToMessage(state)
      writeJson(res, 200, {
        id: state.id || `chatcmpl-${crypto.randomUUID().replace(/-/g, '')}`,
        object: 'chat.completion',
        created: state.created,
        model: state.model,
        choices: [{ index: 0, message, finish_reason: finishReason, logprobs: null }],
        ...(state.usage ? { usage: state.usage } : {}),
      })
      return
    }

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    })
    let sentDone = false
    const writeData = (obj) => {
      if (res.writableEnded || res.destroyed) return false
      try {
        res.write(`data: ${JSON.stringify(obj)}\n\n`)
        return true
      } catch {
        return false
      }
    }
    const writeDone = () => {
      if (sentDone) return
      sentDone = true
      if (!res.writableEnded && !res.destroyed) {
        try { res.write('data: [DONE]\n\n') } catch {}
      }
    }

    // 额度/会员提示保护：正文初始短片段若疑似额度提示则暂存，确认不是后再按原样流式写出。
    let noticeState = 'checking' // checking | suspicious | safe
    let noticeProbe = ''
    let pendingChunks = []
    let quotaHit = false
    const flushPending = () => {
      if (pendingChunks.length === 0) return
      const list = pendingChunks
      pendingChunks = []
      for (const c of list) writeData(c)
    }

    try {
      for await (const item of iterateUpstream(upstream)) {
        if (res.writableEnded || res.destroyed) break
        if (item === '[DONE]') {
          if (!quotaHit) flushPending()
          writeDone()
          break
        }
        const chunk = normalizeChunk(item)
        if (!chunk) continue
        if (chunk.__error) {
          writeData({ error: chunk.__error })
          writeDone()
          break
        }
        const card = quotaNoticeFromChunk(chunk)
        if (card) {
          quotaHit = true
          pendingChunks = []
          writeData({ error: { message: quotaNoticeMessage(payload.model, `${card.text} ${card.reason}`), type: 'rate_limit_error', code: 'insufficient_quota' } })
          writeDone()
          break
        }
        if (!Array.isArray(chunk.choices) || chunk.choices.length === 0) {
          // 无 choices 但带 usage 的末帧也原样传递（pi-ai 会读取 usage）。
          if (!chunk.usage) continue
        }
        if (noticeState !== 'safe') {
          let piece = ''
          for (const c of chunk.choices || []) {
            const d = c?.delta || c?.message || {}
            if (typeof d.content === 'string' && d.content) piece += d.content
          }
          if (piece) {
            noticeProbe += piece
            if (isQuotaNotice(noticeProbe)) {
              quotaHit = true
              pendingChunks = []
              writeData({ error: { message: quotaNoticeMessage(payload.model, noticeProbe), type: 'rate_limit_error', code: 'insufficient_quota' } })
              writeDone()
              break
            }
            const decideSafe = noticeProbe.length >= 6 && (!hasQuotaHint(noticeProbe) || noticeProbe.length > 600)
            if (decideSafe) {
              noticeState = 'safe'
              flushPending()
              writeData(chunk)
            } else {
              noticeState = 'suspicious'
              pendingChunks.push(chunk)
            }
            continue
          }
          // 尚无正文：checking 阶段（如首帧 role 或 reasoning）直接透传；已暂存则保持顺序。
          if (noticeState === 'checking') {
            writeData(chunk)
            continue
          }
          pendingChunks.push(chunk)
          continue
        }
        writeData(chunk)
      }
    } catch (error) {
      if (!abort.signal.aborted) {
        logger?.warn?.('dsh-qianwen-bridge: SSE 流中断', error instanceof Error ? error.message : String(error))
      }
    } finally {
      if (!quotaHit) flushPending()
      writeDone()
      if (!res.writableEnded) res.end()
    }
  }

  const server = http.createServer((req, res) => {
    const remote = req.socket.remoteAddress ?? ''
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) {
      writeOpenAiError(res, 403, 'loopback only')
      return
    }
    if (req.headers.authorization !== `Bearer ${token}`) {
      writeOpenAiError(res, 401, 'missing or invalid shim bearer token', 'authentication_error')
      return
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/v1/models' && req.method === 'GET') {
      writeJson(res, 200, {
        object: 'list',
        data: catalog.current().map((m) => ({ id: m.id, object: 'model', owned_by: 'qianwen' })),
      })
      return
    }
    if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
      void handleChat(req, res).catch((error) => {
        logger?.error?.('dsh-qianwen-bridge: shim handler failed', error)
        writeOpenAiError(res, 500, error instanceof Error ? error.message : String(error), 'internal_error')
      })
      return
    }
    writeOpenAiError(res, 404, `no route for ${req.method ?? 'GET'} ${url.pathname}`)
  })

  const ready = new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        reject(new Error('shim did not bind a TCP port'))
        return
      }
      port = address.port
      resolve()
    })
  })
  ready.catch((error) => logger?.error?.('dsh-qianwen-bridge: shim failed to listen', error))

  return {
    ready,
    baseUrl: () => `http://127.0.0.1:${String(port)}`,
    token: () => token,
    close: () => new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections?.()
    }),
  }
}

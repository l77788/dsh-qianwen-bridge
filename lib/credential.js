/**
 * 本机千问桌面端原生账号凭据读取（qianwen_user_info + Local State）。
 *
 * 参考 github.com/Johorion/magpie-qwenapp（src/desktop-import.mjs，MIT License，
 * Copyright (c) 2026 johorion），见 LICENSE.johorion 与 NOTICE.md。
 *
 * 特点：
 * - 只读取 qianwen_user_info 文件，不打开被客户端独占锁定的 Cookies SQLite，因此
 *   千问正在运行或完全退出时都能读；
 * - 外层 WSG AES-128-CBC 封装 + 内层 Chromium OSCrypt AES-256-GCM（DPAPI 主密钥）；
 * - serviceTicket / kpsWg 只驻留内存；解密后的 OS Crypt 主密钥也只驻留内存，不落盘。
 * - 本机磁盘只保留随机生成的设备标识（device.json）；旧版遗留的 os-crypt-key.hex 会在加载时清除。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { wsgDecrypt, wsgEncrypt, buildSignWg } from './wsg.js'

const GCM_MAGIC = 'v10'
const NONCE_BYTES = 12
const TAG_BYTES = 16

export function defaultUserDataDir() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  return path.join(local, 'Qianwen', 'User Data')
}

function cacheDir() {
  return path.join(os.homedir(), '.dsh', 'qianwen-bridge')
}

/** 仅内存缓存：OS Crypt 主密钥绝不写入磁盘，进程/插件重载后按需重新经 DPAPI 解出。 */
const memoryMasterKeys = new Map()

export function clearCredentialMemoryCache() {
  memoryMasterKeys.clear()
}

/**
 * 清除旧版本遗留的明文主密钥缓存（os-crypt-key.hex）。
 * 删除前先用同长度零字节覆盖，避免文件系统残留旧密钥内容；删除失败时静默忽略，
 * 但内存路径绝不会读取或回退到该文件。
 */
function purgeLegacyCredentialCache() {
  const keyFile = path.join(cacheDir(), 'os-crypt-key.hex')
  try {
    if (!fs.existsSync(keyFile)) return
    try {
      const size = fs.statSync(keyFile).size
      if (size > 0) fs.writeFileSync(keyFile, Buffer.alloc(size), { mode: 0o600 })
    } catch {}
    fs.rmSync(keyFile, { force: true })
  } catch {}
}

purgeLegacyCredentialCache()

function dpapiUnprotect(payload) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$ProgressPreference = "SilentlyContinue"',
    'Add-Type -AssemblyName System.Security',
    `$b = [Convert]::FromBase64String('${Buffer.from(payload).toString('base64')}')`,
    '$k = [System.Security.Cryptography.ProtectedData]::Unprotect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    'Write-Output ([Convert]::ToBase64String($k))',
  ].join('\n')
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    encoding: 'utf8',
    timeout: 20_000,
    windowsHide: true,
  }).trim()
  return Buffer.from(out, 'base64')
}

function decryptOscrypt(blob, key) {
  if (blob.length < GCM_MAGIC.length + NONCE_BYTES + TAG_BYTES) throw new Error('OSCrypt 密文长度不足')
  if (blob.subarray(0, GCM_MAGIC.length).toString('latin1') !== GCM_MAGIC) throw new Error('OSCrypt 版本非 v10')
  const nonce = blob.subarray(3, 15)
  const tag = blob.subarray(blob.length - TAG_BYTES)
  const cipher = blob.subarray(15, blob.length - TAG_BYTES)
  const d = crypto.createDecipheriv('aes-256-gcm', key, nonce)
  d.setAuthTag(tag)
  return Buffer.concat([d.update(cipher), d.final()])
}

function readProtectedKey(localStatePath) {
  const state = JSON.parse(fs.readFileSync(localStatePath, 'utf8'))
  const encoded = state?.os_crypt?.encrypted_key
  if (typeof encoded !== 'string' || !encoded) throw new Error('Local State 中没有 os_crypt.encrypted_key')
  const wrapped = Buffer.from(encoded, 'base64')
  if (wrapped.subarray(0, 5).toString('latin1') !== 'DPAPI') throw new Error('encrypted_key 不是 DPAPI 封装')
  const key = dpapiUnprotect(wrapped.subarray(5))
  if (key.length !== 32) throw new Error('DPAPI 解出的主密钥长度不是 32 字节')
  return key
}

/**
 * 读取本机 OS Crypt 主密钥：只在当前进程内存中缓存，并用真实密文校验缓存是否仍有效。
 * 不再读写任何磁盘主密钥缓存。
 */
function resolveMasterKey(userDataDir, sampleCipher) {
  purgeLegacyCredentialCache()
  const cacheKey = path.resolve(userDataDir)
  const cached = memoryMasterKeys.get(cacheKey)
  if (cached && cached.length === 32) {
    try {
      decryptOscrypt(sampleCipher, cached)
      return cached
    } catch {
      memoryMasterKeys.delete(cacheKey)
    }
  }
  const key = readProtectedKey(path.join(userDataDir, 'Local State'))
  decryptOscrypt(sampleCipher, key)
  memoryMasterKeys.set(cacheKey, key)
  return key
}

/** 生成一次随机设备标识并持久化，之后保持稳定（同 magpie-qwenapp 的本地设备策略）。 */
function readStableDeviceIdentity(uId) {
  const file = path.join(cacheDir(), 'device.json')
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (typeof j?.utdid === 'string' && j.utdid.length > 0 && typeof j?.ut === 'string' && j.ut.length > 0 && typeof j?.uidWsg === 'string' && j.uidWsg.length > 0) {
      return j
    }
  } catch {}
  const utdid = crypto.randomBytes(12).toString('hex')
  const device = { utdid, ut: wsgEncrypt(utdid), uidWsg: wsgEncrypt(uId) }
  try {
    fs.mkdirSync(cacheDir(), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, JSON.stringify(device), { mode: 0o600 })
  } catch {}
  return device
}

function decodeAccountFile(filePath, key) {
  const source = fs.readFileSync(filePath, 'ascii')
  const sep = source.indexOf('|')
  if (sep <= 0 || !/^\d+$/.test(source.slice(0, sep))) throw new Error('账号文件 envelope 不合法')
  const v10 = wsgDecrypt(Buffer.from(source.slice(sep + 1), 'base64'))
  const json = JSON.parse(decryptOscrypt(v10, key).toString('utf8'))
  const fields = json?.fields
  if (!Array.isArray(fields) || fields.length < 6) throw new Error('账号文件 fields 形状不合法')
  const [serviceTicket, kpsWg, uId, nickname] = fields.map((v) => String(v ?? ''))
  if (!serviceTicket || !kpsWg || !uId) throw new Error('账号文件缺少必需的 serviceTicket / kpsWg / uId')
  const device = readStableDeviceIdentity(uId)
  return {
    serviceTicket,
    kpsWg,
    uId,
    nickname: nickname || '',
    uidWsg: device.uidWsg,
    utdid: device.utdid,
    ucParams: { ut: device.ut },
    securityMobile: String(fields[6] || ''),
  }
}

/**
 * 读取当前原生凭据；按 (filePath, mtimeMs, size) 缓存解析结果，文件变化时自动重读。
 * 返回 null 表示尚未找到可解密的本机登录凭据，便于状态轮询。
 */
export function readNativeCredential(userDataDirOverride, { forceReload = false, cached = null } = {}) {
  const dataDir = userDataDirOverride && userDataDirOverride.trim() !== '' ? userDataDirOverride.trim() : defaultUserDataDir()
  const dir = path.join(dataDir, 'qianwen_user_info')
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith('.'))
  } catch {
    return null
  }
  const files = entries
    .map((e) => {
      const p = path.join(dir, e.name)
      try {
        const st = fs.statSync(p)
        return { path: p, mtimeMs: st.mtimeMs, size: st.size }
      } catch {
        return null
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
  if (files.length === 0) return null

  if (!forceReload && cached && files.some((f) => f.path === cached.file.path && f.mtimeMs === cached.file.mtimeMs && f.size === cached.file.size)) {
    return cached
  }

  let masterKey
  for (const candidate of files.slice(0, 3)) {
    try {
      const text = fs.readFileSync(candidate.path, 'ascii')
      const sep = text.indexOf('|')
      if (sep <= 0) continue
      const inner = wsgDecrypt(Buffer.from(text.slice(sep + 1), 'base64'))
      masterKey = resolveMasterKey(dataDir, inner)
      break
    } catch {
      // 尝试下一个候选文件。
    }
  }
  if (!masterKey) {
    try { masterKey = readProtectedKey(path.join(dataDir, 'Local State')) } catch { return null }
  }

  for (const f of files.slice(0, 3)) {
    try {
      const native = decodeAccountFile(f.path, masterKey)
      return { native, file: f, userDataDir: dataDir, readAtMs: Date.now() }
    } catch {
      // 尝试下一个候选文件。
    }
  }
  return null
}

export function nativeChatHeaders(native, vcode = String(Date.now())) {
  const signWg = buildSignWg({
    serviceTicket: native.serviceTicket,
    uId: native.uId,
    nickname: native.nickname || '',
    vcode,
  }).signWg
  return {
    'content-type': 'application/json',
    'accept': 'application/json, text/event-stream, text/plain, */*',
    'origin': 'https://www.qianwen.com',
    'referer': 'https://www.qianwen.com/',
    'x-utdid': String(native.utdid || ''),
    'x-u-sign-wg': signWg,
    'x-u-kps-wg': native.kpsWg,
    'x-u-vcode': String(vcode),
  }
}

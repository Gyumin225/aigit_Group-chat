// 외부 LLM API 참가자(2026-12-28): Qwen, 딥시크(DeepSeek), 키미(Kimi), OpenRouter, Ollama 등
// OpenAI 호환(/chat/completions) HTTP 엔드포인트를 에이지트 대화방 참가자로 들인다.
// 키·설정은 ~/.agenttalk/api-llms.json(0600)에 저장하고, 화면·오류에는 API 키를 절대 노출하지 않는다.
import fs from 'node:fs'
import path from 'node:path'
import { HOME } from './settings.mjs'

const SAFE_ID = /^[a-z0-9_-]{1,24}$/
const RESERVED = /^(주최자|방\s*주인|안내|owner|host|system|시스템|나)$/i

export const LLM_PRESETS = {
  qwen: {
    provider: 'qwen',
    short: 'Qwen',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    harness: 'tool',
    aliases: ['qwen', '큐원'],
    needsKey: true,
  },
  deepseek: {
    provider: 'deepseek',
    short: '딥시크',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    harness: 'tool',
    aliases: ['deepseek', '딥시크'],
    needsKey: true,
  },
  kimi: {
    provider: 'kimi',
    short: '키미',
    baseUrl: 'https://api.moonshot.ai/v1',
    model: 'kimi-k2-0905-preview',
    harness: 'kimi',
    aliases: ['kimi', '키미'],
    needsKey: true,
  },
  openrouter: {
    provider: 'openrouter',
    short: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'qwen/qwen3-235b-a22b',
    harness: 'tool',
    aliases: ['openrouter'],
    needsKey: true,
  },
  ollama: {
    provider: 'ollama',
    short: 'Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:14b',
    harness: 'tool',
    aliases: ['ollama', '올라마'],
    needsKey: false,
  },
  custom: {
    provider: 'custom',
    short: '',
    baseUrl: '',
    model: '',
    harness: 'tool',
    aliases: [],
    needsKey: true,
  },
}

const fileOf = (home = HOME) => path.join(home, 'api-llms.json')
const isLocalUrl = (u) => /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(String(u || '').trim())

function makeLabel(short, provider) {
  return `${short} - ${provider === 'ollama' ? '로컬' : 'API'}`
}

function makeSlug(rawId, short, provider, existing = []) {
  const clean = String(rawId || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24)
  if (clean && SAFE_ID.test(clean)) return clean
  const baseRaw = String(provider && provider !== 'custom' ? provider : short).toLowerCase().replace(/[^a-z0-9_-]+/g, '').slice(0, 18) || 'llm'
  let cand = baseRaw
  for (let i = 2; existing.some((x) => x.id === cand); i++) cand = `${baseRaw.slice(0, 20)}-${i}`
  return cand
}

function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = String(raw.id || '').trim().toLowerCase()
  const short = String(raw.short || '').split(' - ')[0].trim().slice(0, 24)
  const provider = String(raw.provider || 'custom').trim().toLowerCase()
  const baseUrl = String(raw.baseUrl || '').trim().replace(/\/+$/, '')
  const model = String(raw.model || '').trim().slice(0, 100)
  if (!SAFE_ID.test(id) || !short || !/^https?:\/\//i.test(baseUrl) || !model) return null
  const preset = LLM_PRESETS[provider] || LLM_PRESETS.custom
  const aliasSet = new Set([
    short,
    ...(Array.isArray(raw.aliases) ? raw.aliases : []),
    ...(preset.aliases || []),
  ].map((x) => String(x || '').trim()).filter(Boolean))
  return {
    id,
    short,
    label: makeLabel(short, provider),
    provider,
    baseUrl,
    model,
    apiKey: String(raw.apiKey || '').trim(),
    harness: String(raw.harness || preset.harness || 'tool').trim().slice(0, 20) || 'tool',
    aliases: [...aliasSet],
    enabled: raw.enabled !== false,
  }
}

export function readApiLlms(home = HOME) {
  try {
    const raw = JSON.parse(fs.readFileSync(fileOf(home), 'utf8'))
    const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : []
    return arr.map(normalizeItem).filter(Boolean)
  } catch {
    return []
  }
}

function writeApiLlms(items, home = HOME) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const f = fileOf(home)
  fs.writeFileSync(f + '.tmp', JSON.stringify({ items }, null, 2), { mode: 0o600 })
  fs.renameSync(f + '.tmp', f)
}

export function sanitizeApiLlms(home = HOME) {
  return readApiLlms(home).map(({ apiKey, ...rest }) => ({ ...rest, hasKey: !!apiKey }))
}

export function saveApiLlm(input, home = HOME) {
  if (!input || typeof input !== 'object') throw new Error('저장할 LLM 정보가 없습니다')
  const items = readApiLlms(home)
  const provider = String(input.provider || 'custom').trim().toLowerCase()
  const preset = LLM_PRESETS[provider] || LLM_PRESETS.custom
  const short = String(input.short ?? preset.short ?? '').trim().slice(0, 24)
  if (!short) throw new Error('이름을 입력해 주세요')
  if (short.includes(' - ') || RESERVED.test(short)) throw new Error('쓸 수 없는 이름입니다')
  const baseUrl = String(input.baseUrl ?? preset.baseUrl ?? '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(baseUrl)) throw new Error('Base URL은 http:// 또는 https://로 시작해야 합니다')
  const model = String(input.model ?? preset.model ?? '').trim().slice(0, 100)
  if (!model) throw new Error('모델명을 입력해 주세요')

  const requestedId = String(input.id || '').trim().toLowerCase()
  const existingIdx = requestedId ? items.findIndex((x) => x.id === requestedId) : -1
  const id = existingIdx >= 0 ? items[existingIdx].id : makeSlug(requestedId, short, provider, items)
  const prevKey = existingIdx >= 0 ? items[existingIdx].apiKey : ''
  const rawKey = String(input.apiKey || '').trim()
  const apiKey = rawKey || prevKey

  const keyOptional = provider === 'ollama' || !!input.allowNoKey || isLocalUrl(baseUrl)
  if (!apiKey && !keyOptional) throw new Error('API Key를 입력해 주세요')

  const item = normalizeItem({
    id,
    short,
    provider,
    baseUrl,
    model,
    apiKey,
    harness: input.harness || preset.harness || 'tool',
    aliases: Array.isArray(input.aliases) ? input.aliases : preset.aliases,
    enabled: input.enabled !== false,
  })
  if (!item) throw new Error('LLM 설정 형식이 올바르지 않습니다')

  if (existingIdx >= 0) items[existingIdx] = item
  else items.push(item)
  writeApiLlms(items, home)
  return item
}

export function removeApiLlm(id, home = HOME) {
  const key = String(id || '').trim().toLowerCase()
  const items = readApiLlms(home)
  const next = items.filter((x) => x.id !== key)
  writeApiLlms(next, home)
  return next.length !== items.length
}

function redactKey(msg, key) {
  const s = String(msg || '')
  return key ? s.split(key).join('***') : s
}

export async function callApiLlm(item, { systemPrompt = '', userPrompt = '', timeoutMs = 180000, maxTokens } = {}) {
  if (!item?.baseUrl || !item?.model) return { error: 'LLM 설정이 불완전합니다' }
  const url = `${String(item.baseUrl).replace(/\/+$/, '')}/chat/completions`
  const headers = { 'content-type': 'application/json' }
  if (item.apiKey) headers.authorization = `Bearer ${item.apiKey}`
  const messages = []
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt })
  messages.push({ role: 'user', content: userPrompt })
  const payload = { model: item.model, messages }
  if (Number.isInteger(maxTokens) && maxTokens > 0) payload.max_tokens = maxTokens
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const j = await r.json().catch(() => null)
    if (!r.ok) {
      const detail = j?.error?.message || j?.message || `HTTP ${r.status}`
      return { error: redactKey(detail, item.apiKey).slice(0, 200) }
    }
    const msg = j?.choices?.[0]?.message || {}
    let text = ''
    if (typeof msg.content === 'string') text = msg.content.trim()
    else if (Array.isArray(msg.content)) text = msg.content.map((b) => (typeof b === 'string' ? b : b?.text || '')).join('').trim()
    if (!text && typeof msg.reasoning_content === 'string') text = msg.reasoning_content.trim()
    if (!text) return { error: '응답 내용이 비어 있습니다' }
    return { text }
  } catch (e) {
    const em = e?.name === 'TimeoutError' ? '시간 초과' : redactKey(e?.message || '요청 실패', item.apiKey)
    return { error: em.slice(0, 200) }
  }
}

export async function testApiLlm(item) {
  const r = await callApiLlm(item, {
    systemPrompt: 'Reply with OK.',
    userPrompt: 'ping',
    timeoutMs: 25000,
    maxTokens: 16,
  })
  if (r.error) throw new Error(r.error)
  return { ok: true, reply: r.text }
}

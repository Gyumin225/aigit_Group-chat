// 슬랙 단톡방 멀티봇 다리(2026-12-28 확장): 닷츠·뮤즈·피클(+ 커스텀 슬랙 봇)을 에이지트 대화방 참가자로 들인다.
// - 공용/비공개 슬랙 단톡방(또는 기존 1:1 DM)에 각 모델을 `<@봇ID>` 멘션으로 병렬 호출하고, Bot User ID/Bot ID로 응답을 정확히 분리해 회수한다.
// - 설정 파일 ~/.agenttalk/dots.json(0600)은 기존 DM 단일 형식도 그대로 읽어 호환한다.
//   node dots-bridge.mjs run      # 상시
//   node dots-bridge.mjs status   # 연결 상태(토큰은 출력하지 않음)
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { HOME, ownerName } from './settings.mjs'

const CFG = path.join(HOME, 'dots.json')
const LOCK = path.join(HOME, 'dots-bridge.pid')
const LOG = path.join(HOME, 'dots-bridge.log')
const PORT = Number(process.env.AGENTTALK_PORT || 48610)
const SLACK = process.env.SLACK_API || 'https://slack.com/api'   // 시험은 가짜 슬랙 주소로
const REPLY_MS = Number(process.env.DOTS_REPLY_MS || 8000)
const QUIET_MS = Number(process.env.DOTS_QUIET_MS || 2000)
const POLL_MS = Number(process.env.DOTS_POLL_MS || 3000)
const LATE_MS = Number(process.env.DOTS_LATE_MS || 30 * 60e3)
const MAX_IN = 3500
const MAX_OUT = 5800
const MAX_CONSUMED = 500
const SAFE_MODEL_ID = /^[a-z0-9_-]{1,24}$/
const O = ownerName()

export const SLACK_MODELS = [
  { id: 'dots', label: '닷츠 - 슬랙', short: '닷츠', harness: 'dots', aliases: ['닷츠', '닷', 'dots', 'dot'], hints: ['dot', 'chatgpt', 'openai'] },
  { id: 'muse', label: '뮤즈 - 슬랙', short: '뮤즈', harness: 'muse', aliases: ['뮤즈', 'muse'], hints: ['muse', 'meta'] },
  { id: 'pickle', label: '피클 - 슬랙', short: '피클', harness: 'pickle', aliases: ['피클', 'pickle'], hints: ['pickle'] },
]

const CUSTOM_ALIASES = [
  { match: /qwen|큐원/i, aliases: ['qwen', '큐원'], harness: 'tool' },
  { match: /deepseek|딥시크/i, aliases: ['deepseek', '딥시크'], harness: 'tool' },
  { match: /kimi|키미/i, aliases: ['kimi', '키미'], harness: 'kimi' },
  { match: /ollama|올라마/i, aliases: ['ollama', '올라마'], harness: 'tool' },
]

export function slackModelDef(id, bot = {}) {
  const key = String(id || '').trim().toLowerCase()
  const preset = SLACK_MODELS.find((m) => m.id === key)
  if (preset) return preset
  const short = String(bot?.short || bot?.name || key).split(' - ')[0].trim().slice(0, 24) || key
  const probe = `${key} ${short} ${bot?.name || ''}`
  const hit = CUSTOM_ALIASES.find((a) => a.match.test(probe))
  const aliasSet = new Set([short, key, ...(Array.isArray(bot?.aliases) ? bot.aliases : []), ...(hit ? hit.aliases : [])].map((x) => String(x || '').trim()).filter(Boolean))
  return {
    id: key,
    short,
    label: `${short} - 슬랙`,
    harness: String(bot?.harness || hit?.harness || 'tool').trim().slice(0, 20) || 'tool',
    aliases: [...aliasSet],
    hints: [],
  }
}

export function normalizeSlackCfg(raw) {
  if (!raw || typeof raw !== 'object' || !raw.token) return null
  const token = String(raw.token).trim()
  if (!token) return null
  if (raw.bots && typeof raw.bots === 'object') {
    const channel = String(raw.channel || '').trim()
    const mode = raw.mode === 'dm' || raw.mode === 'channel' ? raw.mode : (/^D/.test(channel) ? 'dm' : 'channel')
    const bots = {}
    for (const [rawId, b] of Object.entries(raw.bots)) {
      const id = String(rawId || '').trim().toLowerCase()
      if (!SAFE_MODEL_ID.test(id) || !b || typeof b !== 'object') continue
      const userId = String(b.userId || '').trim()
      const botId = String(b.botId || '').trim()
      const bChan = String(b.channel || '').trim()
      // prefix: 봇 계정이 없는 모델(예: Muse 커넥터)은 사용자 계정으로 「[뮤즈]」처럼 머리말을 붙여 답한다 → 머리말로 답을 가려낸다
      const prefix = String(b.prefix || '').trim().slice(0, 20)
      if (!userId && !botId && !bChan && !prefix) continue
      const entry = {
        userId,
        botId,
        name: String(b.name || '').trim().slice(0, 60),
      }
      if (bChan) entry.channel = bChan
      if (prefix) entry.prefix = prefix
      if (b.short) entry.short = String(b.short).split(' - ')[0].trim().slice(0, 24)
      if (b.harness) entry.harness = String(b.harness).trim().slice(0, 20)
      if (Array.isArray(b.aliases) && b.aliases.length) {
        entry.aliases = b.aliases.map((x) => String(x || '').trim().slice(0, 24)).filter(Boolean).slice(0, 8)
      }
      bots[id] = entry
    }
    return {
      token,
      mode,
      channel,
      channelName: String(raw.channelName || '').trim().slice(0, 80),
      bots,
    }
  }
  // 레거시 단일 DM 형식 호환: { token, channel, name, botUserId?, botId? }
  if (raw.channel) {
    const channel = String(raw.channel).trim()
    const mode = /^D/.test(channel) ? 'dm' : 'channel'
    return {
      token,
      mode,
      channel,
      channelName: String(raw.name || 'DM').trim().slice(0, 80),
      bots: {
        dots: {
          userId: String(raw.botUserId || '').trim(),
          botId: String(raw.botId || '').trim(),
          name: String(raw.name || 'Dot').trim().slice(0, 60),
          channel,
        },
      },
    }
  }
  return null
}

export function sanitizeSlackCfg(raw) {
  const c = normalizeSlackCfg(raw)
  if (!c) {
    return { hasToken: !!(raw && raw.token), configured: false, mode: 'channel', channel: '', channelName: '', bots: {} }
  }
  const bots = {}
  for (const [id, b] of Object.entries(c.bots)) {
    const def = slackModelDef(id, b)
    bots[id] = { ...b, label: def.label, short: def.short, harness: def.harness }
  }
  return {
    hasToken: !!c.token,
    configured: !!(c.token && c.channel && Object.keys(bots).length > 0),
    mode: c.mode,
    channel: c.channel,
    channelName: c.channelName,
    bots,
  }
}

const log = (...a) => {
  const l = `${new Date().toISOString()} ${a.join(' ')}\n`
  try { fs.appendFileSync(LOG, l, { mode: 0o600 }) } catch {}
  process.stdout.write(l)
}
const sleep = (ms) => new Promise((k) => setTimeout(k, ms))
const rawCfg = () => { try { return JSON.parse(fs.readFileSync(CFG, 'utf8')) } catch { return null } }
const cfg = () => normalizeSlackCfg(rawCfg())
const ownerToken = () => fs.readFileSync(path.join(HOME, 'owner.token'), 'utf8').trim()
const shortOf = (n) => String(n || '').split(' - ')[0].trim()

async function api(method, p, { token = ownerToken(), body } = {}) {
  const r = await fetch(`http://127.0.0.1:${PORT}${p}`, {
    method,
    headers: { connection: 'close', 'x-agenttalk': token, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
  return j
}

// 슬랙 Web API (토큰은 머리글로만, 기록에 남기지 않음)
async function slackRaw(token, method, args = {}) {
  const r = await fetch(`${SLACK}/${method}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
    body: new URLSearchParams(Object.entries(args).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)])),
    signal: AbortSignal.timeout(20000),
  })
  return r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }))
}

function slackErr(method, j) {
  const map = {
    invalid_auth: '슬랙 토큰이 맞지 않습니다. xoxp-로 시작하는 사용자 토큰을 넣어 주세요.',
    not_authed: '슬랙 토큰이 없습니다.',
    missing_scope: `슬랙 토큰에 권한이 모자랍니다(${j.needed || 'chat:write, channels:read, channels:history, groups:read, groups:history, im:read, im:history, users:read'}).`,
    token_revoked: '슬랙 토큰이 취소되었습니다.',
  }
  return new Error(map[j.error] || `슬랙 ${method}: ${j.error || '실패'}`)
}

async function slack(token, method, args = {}) {
  const j = await slackRaw(token, method, args)
  if (!j.ok) throw slackErr(method, j)
  return j
}

// 설정 화면용: 워크스페이스 정보 + 공용/비공개 채널 + 봇 목록 + 추천 매핑
export async function slackInspect(token) {
  const auth = await slack(token, 'auth.test')
  let missingChannelScope = false
  let channels = []
  const chRes = await slackRaw(token, 'conversations.list', {
    types: 'public_channel,private_channel',
    exclude_archived: true,
    limit: 200,
  })
  if (chRes.ok) {
    channels = (chRes.channels || [])
      .map((c) => ({
        id: c.id,
        name: c.name || c.id,
        isPrivate: !!c.is_private,
        isMember: !!c.is_member,
        numMembers: c.num_members || 0,
      }))
      .sort((a, b) => (Number(b.isMember) - Number(a.isMember)) || a.name.localeCompare(b.name))
  } else if (chRes.error === 'missing_scope') {
    missingChannelScope = true
  } else {
    throw slackErr('conversations.list', chRes)
  }

  const botMap = new Map()
  const addBot = (b) => {
    if (!b?.userId || b.userId === 'USLACKBOT') return
    const prev = botMap.get(b.userId)
    if (!prev) botMap.set(b.userId, b)
    else botMap.set(b.userId, { ...prev, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v)) })
  }

  const ulRes = await slackRaw(token, 'users.list', { limit: 200 })
  if (ulRes.ok) {
    for (const u of ulRes.members || []) {
      if (u.deleted || u.id === 'USLACKBOT') continue
      if (!(u.is_bot || u.is_app_user)) continue
      addBot({
        userId: u.id,
        botId: u.profile?.bot_id || '',
        name: u.profile?.display_name || u.real_name || u.name || 'App',
        handle: u.name || '',
      })
    }
  }

  const dms = []
  const imRes = await slackRaw(token, 'conversations.list', { types: 'im', limit: 200 })
  if (imRes.ok) {
    for (const c of (imRes.channels || []).slice(0, 60)) {
      if (!c.user || c.user === 'USLACKBOT') continue
      try {
        const u = (await slack(token, 'users.info', { user: c.user })).user
        if (u?.is_bot || u?.is_app_user) {
          const name = u.profile?.display_name || u.real_name || u.name || 'App'
          dms.push({ channel: c.id, name, userId: u.id, botId: u.profile?.bot_id || '' })
          addBot({ userId: u.id, botId: u.profile?.bot_id || '', name, handle: u.name || '', dmChannel: c.id })
        }
      } catch {}
    }
  }

  const bots = [...botMap.values()].sort((a, b) => a.name.localeCompare(b.name))
  const suggested = {}
  for (const def of SLACK_MODELS) {
    const hit = bots.find((b) => {
      const hay = `${b.name} ${b.handle}`.toLowerCase()
      return def.hints.some((h) => hay.includes(h))
    })
    if (hit) suggested[def.id] = { userId: hit.userId, botId: hit.botId || '', name: hit.name }
  }

  return {
    auth: { userId: auth.user_id || '', team: auth.team || '', user: auth.user || '' },
    channels,
    dms,
    bots,
    suggested,
    missingChannelScope,
  }
}

// 기존 호환용
export async function slackDms(token) {
  await slack(token, 'auth.test')
  const ims = (await slack(token, 'conversations.list', { types: 'im', limit: 200 })).channels || []
  const out = []
  for (const c of ims.slice(0, 60)) {
    try {
      const u = (await slack(token, 'users.info', { user: c.user })).user
      if (u?.is_bot || u?.is_app_user) out.push({ channel: c.id, name: u.profile?.display_name || u.real_name || u.name || 'App' })
    } catch {}
  }
  return out
}

function escapeRx(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }

function mentionsDef(text, def) {
  const t = String(text || '')
  if (/(^|[\s(])@(all|모두|전체)(?=$|[\s.,!?:;)]|님|에게|한테)/i.test(t)) return true
  for (const alias of def.aliases || [def.short]) {
    const a = String(alias || '').trim()
    if (!a) continue
    const flags = /^[a-z0-9._-]+$/i.test(a) ? 'i' : ''
    const rx = new RegExp(`@${escapeRx(a)}(?:$|[\\s.,!?:;)\\]]|(?:님|아|야|은|는|이|가|께|도|의|을|를|에게|한테)(?:$|[\\s.,!?:;]))`, flags)
    if (rx.test(t)) return true
  }
  return false
}

function buildPrompt(x, def, bot, mode) {
  // 지휘자 이름이 호출된 모델 자신으로 잡히면(지휘자가 방에 없을 때) '방 주인'으로 표기
  let coord = String(x.coordinator || 'Codex').trim()
  if (!coord || coord.toLowerCase() === String(def.short).toLowerCase() || (def.aliases || []).some((a) => a.toLowerCase() === coord.toLowerCase())) coord = '방 주인'
  // 짧고 자연스러운 안내만 붙인다(긴 규칙문은 봇이 응답을 미루거나 거르는 원인이 됨)
  const rule = `(${O}의 에이지트 지휘자 ${coord}의 웹 작업 요청입니다. 결제·송금·게시·발송·삭제처럼 되돌릴 수 없는 일은 하지 말고 「${O} 확인 필요: …」라고만 답해 주세요.)`

  const quote = (t) => String(t || '').split('\n').map((l) => '│ ' + l).join('\n')
  const formatMsg = (m, label) => `[${label}] ${m.text}`

  let body = ''
  if (Array.isArray(x.msgs) && x.msgs.length) {
    const coordLower = coord.toLowerCase()
    const isDirective = (m) => m.from === 'owner' || shortOf(m.from).toLowerCase() === coordLower || mentionsDef(m.text, def)
    const dirIdxs = []
    for (let i = 0; i < x.msgs.length; i++) if (isDirective(x.msgs[i])) dirIdxs.push(i)

    const picked = []
    if (dirIdxs.length) {
      const keepDirs = dirIdxs.slice(-3)
      const firstDir = keepDirs[0]
      if (firstDir > 0 && !isDirective(x.msgs[firstDir - 1])) {
        const cm = x.msgs[firstDir - 1]
        picked.push(formatMsg(cm, `참고 맥락 · ${shortOf(cm.from).replace(/[\n[\]]/g, ' ')}`))
      }
      for (const idx of keepDirs) {
        const m = x.msgs[idx]
        const who = shortOf(m.from).replace(/[\n[\]]/g, ' ')
        const label = m.from === 'owner'
          ? '지시 · 방 주인'
          : who.toLowerCase() === coordLower
            ? `지시 · 로컬 지휘자(${who})`
            : `지시 · ${who}`
        picked.push(formatMsg(m, label))
      }
    } else {
      for (const m of x.msgs.slice(-2)) {
        const who = m.from === 'owner' ? '방 주인' : shortOf(m.from).replace(/[\n[\]]/g, ' ')
        picked.push(formatMsg(m, m.from === 'owner' ? '지시 · 방 주인' : `참고 · ${who}`))
      }
    }
    body = picked.join('\n\n')
  } else {
    body = quote(x.text)
  }

  if (body.length > MAX_IN) body = '…(앞부분 줄임)\n' + body.slice(-MAX_IN)
  const mention = bot?.prefix ? `@${def.short} ` : mode === 'channel' && bot?.userId ? `<@${bot.userId}> ` : ''
  return `${mention}${body}\n\n${rule}`
}

function matchesBot(m, bot, me, mode) {
  if (!m || !(m.text || '').trim()) return false
  if (m.subtype === 'channel_join' || m.subtype === 'channel_leave') return false
  if (bot?.prefix) return String(m.text).replace(/^[\s*_~>`]+/, '').startsWith(bot.prefix)
  if (m.user === me && !m.bot_id) return false
  if (mode === 'channel' || bot?.userId || bot?.botId) {
    if (bot?.userId && m.user === bot.userId) return true
    if (bot?.botId && m.bot_id === bot.botId) return true
    return false
  }
  return m.user !== me
}

const activeRequests = new Map() // 같은 봇에 요청이 겹치면 스레드 답변으로만 연결
const consumedTs = new Map()  // 모델별 이미 회수한 ts 기록(메인 채널 재수집 방지)

function getConsumed(modelId) {
  let s = consumedTs.get(modelId)
  if (!s) { s = new Set(); consumedTs.set(modelId, s) }
  return s
}

function rememberTs(modelId, keys) {
  const s = getConsumed(modelId)
  for (const k of keys) s.add(k)
  while (s.size > MAX_CONSUMED) {
    const first = s.values().next().value
    if (first === undefined) break
    s.delete(first)
  }
}

async function ask(modelId, x, onMore, onSent) {
  const c = cfg()
  const bot = c?.bots?.[modelId]
  const channel = bot?.channel || c?.channel
  if (!c?.token || !channel || !bot) {
    throw new Error('슬랙 연결 정보가 없습니다. 설정에서 슬랙 단톡방 연결을 확인해 주세요.')
  }
  const key = JSON.stringify([channel, modelId])
  let requests = activeRequests.get(key)
  if (!requests) activeRequests.set(key, requests = new Set())
  const request = { threadedOnly: requests.size > 0 }
  for (const previous of requests) previous.threadedOnly = true
  requests.add(request)
  try {
    const def = slackModelDef(modelId, bot)
    const mode = /^D/.test(channel) ? 'dm' : c.mode
    const text = buildPrompt(x, def, bot, mode)
    const me = (await slack(c.token, 'auth.test')).user_id
    const sent = await slack(c.token, 'chat.postMessage', { channel, text, unfurl_links: false })
    sentTs.add(sent.ts)   // 다리가 올린 지시(와 그 스레드 답)는 동기화에서 뺀다(ask가 직접 회수)
    onSent('https://app.slack.com/archives/' + channel + '/p' + sent.ts.replace('.', ''))
    const sentNum = Number(sent.ts)
    const consumed = getConsumed(modelId)
    const got = new Map()
    let last = Date.now(), first = 0
    const t0 = Date.now()
    while (Date.now() - t0 < LATE_MS) {
      await sleep(POLL_MS)
      const [mainRes, thRes] = await Promise.all([
        request.threadedOnly ? Promise.resolve({ ok: false }) : slackRaw(c.token, 'conversations.history', { channel, oldest: sent.ts, limit: 50 }),
        slackRaw(c.token, 'conversations.replies', { channel, ts: sent.ts, limit: 50 }),
      ].map((request) => request.catch((e) => {
        log('슬랙 답 조회 오류', modelId, e.cause?.code || e.name)
        return { ok: false }
      })))
      const main = !request.threadedOnly && mainRes.ok ? (mainRes.messages || []).filter((m) => (
        Number(m.ts) > sentNum &&
        (!m.thread_ts || m.thread_ts === sent.ts) &&
        (got.has(m.ts) || !consumed.has(m.ts))
      )) : []
      let thread = []
      if (thRes.ok) thread = (thRes.messages || []).filter((m) => m.ts !== sent.ts)
      for (const m of [...main, ...thread]) {
        if (m.ts === sent.ts || !matchesBot(m, bot, me, mode)) continue
        const key = m.ts
        const prevText = got.get(key)
        if (prevText !== m.text) {
          mirrored.add(m.ts)
          got.set(key, m.text)
          last = Date.now()
          first ||= Date.now()
        }
      }
      if (first && Date.now() - last >= QUIET_MS) break
    }
    if (got.size) rememberTs(modelId, got.keys())
    // 첫 답(「지시 접수」 등) 뒤에 실제 결과가 늦게 오는 경우: 같은 스레드를 LATE_MS까지 계속 보고 새 답을 따로 올린다
    if (onMore) {
      const seen = new Set(got.keys())
      ;(async () => {
        while (Date.now() - t0 < LATE_MS) {
          await sleep(5000)
          try {
            const th = await slackRaw(c.token, 'conversations.replies', { channel, ts: sent.ts, limit: 100 })
            if (!th.ok) continue
            const fresh = (th.messages || []).filter((m) => m.ts !== sent.ts && !seen.has(m.ts) && matchesBot(m, bot, me, mode))
            for (const m of fresh.sort((a, b) => Number(a.ts) - Number(b.ts))) {
              seen.add(m.ts); rememberTs(modelId, [m.ts])
              await onMore(String(m.text).replace(/\s*\*?(다음을 사용하여 보냄|Sent using)\*?\s*\S+\s*$/i, '').trim())
            }
          } catch (e) { log('추가 답 확인 오류', modelId, e.message) }
        }
      })()
    }
    // 커넥터가 붙이는 꼬리(「*다음을 사용하여 보냄* Muse」 / 「Sent using Muse」)는 떼어 낸다
    const tidy = (t) => String(t).replace(/\s*\*?(다음을 사용하여 보냄|Sent using)\*?\s*\S+\s*$/i, '').trim()
    return [...got.entries()].sort((a, b) => Number(a[0]) - Number(b[0])).map(([, t]) => tidy(t)).join('\n\n').trim()
  } finally {
    requests.delete(request)
    if (!requests.size) activeRequests.delete(key)
  }
}

function inferModel(name, c) {
  const short = shortOf(name).toLowerCase()
  const preset = SLACK_MODELS.find((m) => m.label.toLowerCase() === String(name || '').toLowerCase() || m.aliases.some((a) => a.toLowerCase() === short))
  if (preset) return preset.id
  if (c?.bots) {
    for (const [id, b] of Object.entries(c.bots)) {
      const def = slackModelDef(id, b)
      if (def.label.toLowerCase() === String(name || '').toLowerCase() || def.short.toLowerCase() === short || id === short) return id
    }
  }
  return 'dots'
}

async function seat(s) {
  const tok = s.code.split('.').slice(2).join('.')
  const base = `/api/rooms/${s.room}`
  const modelId = String(s.model || inferModel(s.name, cfg())).toLowerCase()
  const def = slackModelDef(modelId, cfg()?.bots?.[modelId])
  log('자리 맡음', s.room, s.name, `[${modelId}]`)
  if (!roomSeats.has(s.room)) roomSeats.set(s.room, new Map())
  roomSeats.get(s.room).set(modelId, tok)
  try {
    for (let fails = 0; ;) {
      let x
      try { x = await api('GET', `${base}/wait`, { token: tok }); fails = 0 } catch { if (++fails > 5) break; await sleep(3000); continue }
      if (x.state === 'wait') continue
      if (x.state === 'done') { log('방 끝', s.room, s.name); break }
      if (x.state !== 'turn') continue
      const onMore = (t) => api('POST', `${base}/aside`, { token: tok, body: { text: t.length > MAX_OUT ? t.slice(0, MAX_OUT) + '…' : t, wakeCoordinator: true, clearPending: true } })
        .then(() => log('추가 답 올림', s.room, modelId, `${t.length}자`), (e) => log('추가 답 올리기 실패', s.room, modelId, e.message))
      let postedLink = ''
      let showPostedLink = false
      const job = ask(modelId, x, onMore, (link) => {
        postedLink = link
        log('슬랙 요청 게시', s.room, modelId, link)
        if (showPostedLink) {
          api('POST', base + '/aside', { token: tok, body: { text: '슬랙에 요청 게시: ' + link, clearPending: false } })
            .catch((e) => log('슬랙 요청 링크 표시 실패', s.room, modelId, e.message))
        }
      })
      const t = await Promise.race([job.then((r) => ({ r }), (e) => ({ e })), sleep(REPLY_MS).then(() => null)])
      try {
        if (!t) {
          showPostedLink = !postedLink
          await api('POST', `${base}/say`, {
            token: tok,
            body: {
              text: postedLink ? '슬랙에 요청을 게시했습니다. 답변 대기 중: ' + postedLink : '슬랙 게시 확인 중입니다. 게시가 확인되면 링크를 표시합니다.',
              req: crypto.randomUUID(),
              pending: true,
            },
          })
          job.then(
            async (r) => {
              const out = r ? (r.length > MAX_OUT ? r.slice(0, MAX_OUT) + '…' : r) : `(${def.short}이(가) 시간 안에 답하지 않았습니다)`
              await api('POST', `${base}/aside`, { token: tok, body: { text: out, wakeCoordinator: true, clearPending: true } })
              log('늦은 답 올림', s.room, modelId, `${out.length}자`)
            },
            async (e) => {
              const out = `(${def.short}에게 묻지 못했습니다: ${e?.message || '오류'})`
              await api('POST', `${base}/aside`, { token: tok, body: { text: out, wakeCoordinator: true, clearPending: true } })
              log('늦은 답 실패 올림', s.room, modelId, e?.message || '')
            },
          ).catch((e) => log('늦은 답 올리기 실패', s.room, modelId, e.message))
          continue
        }
        const out = t.e ? `(${def.short}에게 묻지 못했습니다: ${t.e.message})` : t.r || `(${def.short}이(가) 답하지 않았습니다)`
        await api('POST', `${base}/say`, {
          token: tok,
          body: {
            text: out.length > MAX_OUT ? out.slice(0, MAX_OUT) + '…' : out,
            req: crypto.randomUUID(),
            pending: false,
          },
        })
        log('차례 처리', s.room, modelId, t.e ? '실패 ' + t.e.message : `말함 ${out.length}자`)
      } catch (e) { log('올리기 실패', s.room, modelId, e.message) }
    }
  } finally {
    seats.delete(s.pid)
    roomSeats.get(s.room)?.delete(modelId)
  }
}

const seats = new Map()

// ---- 슬랙 단톡방 → 에이지트 동기화 ----
// 사람이 슬랙에서 직접 쓴 글과, 그 글에 달린 에이전트 답을 에이지트 방(dots.json의 mirrorRoom, 없으면 하지 않음)에 올린다.
// 다리가 올린 지시와 그 스레드 답은 ask()가 회수하므로 뺀다. 다리 시작 이후 글만, 최근 1시간 범위만 본다.
const sentTs = new Set()
const roomSeats = new Map()   // room → Map(modelId → 자리 토큰)
const threadVersions = new Map()
const replyPrefix = '[에이지트 · '
const syncStart = Date.now()
async function publishReplies() {
  const raw = rawCfg()
  const c = cfg()
  if (!c?.token || !c.channel || c.mode === 'dm' || raw?.mirror === false) return
  const room = String(raw.mirrorRoom || '')
  if (!/^[a-z0-9_-]+$/i.test(room) || !/^[A-Z0-9]+$/.test(c.channel)) return
  const file = path.join(HOME, 'rooms', room + '.json')
  const cursor = path.join(HOME, 'slack-out-' + room + '-' + c.channel + '.json')
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  let n = fs.existsSync(cursor) ? JSON.parse(fs.readFileSync(cursor, 'utf8')).n
    : data.messages.findLast(m => m.at < syncStart)?.n || 0
  function savePosition() {
    fs.writeFileSync(cursor + '.tmp', JSON.stringify({ n }), { mode: 0o600 })
    fs.renameSync(cursor + '.tmp', cursor)
  }
  if (!fs.existsSync(cursor)) savePosition()
  const initial = n
  for (const m of data.messages.slice(n)) {
    const author = data.people.find(p => p.id === m.by)
    if (m.kind === 'talk' && author?.machine === 'toolrun' && m.text?.trim()) {
      const body = m.text.replace(/xox[a-z]-[\w-]+|sk-[\w-]{16,}/gi, '[인증정보 숨김]')
      const text = replyPrefix + author.name + ']\n' + body
      const sent = await slack(c.token, 'chat.postMessage', {
        channel: c.channel, text, parse: 'none', unfurl_links: false, unfurl_media: false,
        client_msg_id: crypto.createHash('sha256').update(room + ':' + c.channel + ':' + m.n).digest('hex').slice(0, 32)
      })
      log('에이지트 답변 게시', room, m.n, sent.ts)
      n = m.n
      savePosition()
      await sleep(1050)
    } else n = m.n
  }
  if (n !== initial) savePosition()
}
async function publishLoop() {
  for (;;) {
    try { await publishReplies() }
    catch (e) { log('에이지트 답변 게시 재시도', e.cause?.code || e.message); await sleep(4000) }
    await sleep(1000)
  }
}

const mirrored = new Set()
const MIRROR_START = Date.now() / 1000
const MIRROR_MS = Number(process.env.DOTS_MIRROR_MS || 2000)
const tidyText = (t) => String(t || '').replace(/\s*\*?(다음을 사용하여 보냄|Sent using)\*?\s*\S+\s*$/i, '').trim()

function speakerOf(m, c) {
  const plain = String(m.text || '').replace(/^[\s*_~>`]+/, '')
  for (const [id, b] of Object.entries(c.bots || {})) {
    if (b.prefix && plain.startsWith(b.prefix) && ((b.userId && m.user === b.userId) || (b.botId && m.bot_id === b.botId))) return { id, name: slackModelDef(id, b).short }
    if (!b.prefix && ((b.userId && m.user === b.userId) || (b.botId && m.bot_id === b.botId))) return { id, name: slackModelDef(id, b).short }
  }
  return { id: null, name: O }
}

async function mirrorOnce() {
  const raw = rawCfg() || {}
  const c = cfg()
  if (!c?.token || !c.channel || c.mode === 'dm' || raw.mirror === false) return
  const room = String(raw.mirrorRoom || '')
  if (!room) return
  const toks = roomSeats.get(room)
  if (!toks || !toks.size) return   // 그 방에 슬랙 참가자가 없으면 올릴 수 없다
  const oldest = String(Date.now() / 1000 - 86400)
  const h = await slackRaw(c.token, 'conversations.history', { channel: c.channel, oldest, limit: 50 })
  if (!h.ok) throw slackErr('conversations.history', h)
  const items = []
  for (const m of h.messages || []) {
    if (!sentTs.has(m.ts) && !m.text?.startsWith(replyPrefix)) items.push(m)
    if (m.reply_count && Number(m.latest_reply) >= MIRROR_START && threadVersions.get(m.ts) !== m.latest_reply) {
      // 요청 스레드에 달린 사용자 답글도 전달한다.
      const r = await slackRaw(c.token, 'conversations.replies', { channel: c.channel, ts: m.ts, limit: 50 })
      if (r.ok) {
        for (const x of r.messages || []) {
          if (x.ts === m.ts) continue
          if (sentTs.has(m.ts) && speakerOf(x, c).id && Date.now()/1000 - Number(m.ts) < LATE_MS/1000) continue
          items.push(x)
        }
        threadVersions.set(m.ts, m.latest_reply)
      }
    }
  }
  items.sort((a, b) => Number(a.ts) - Number(b.ts))
  for (const m of items) {
    if (mirrored.has(m.ts) || Number(m.ts) < MIRROR_START) continue
    if (m.text?.startsWith(replyPrefix) || m.text?.includes("의 에이지트 지휘자 ")) continue
    if (sentTs.has(m.ts)) { mirrored.add(m.ts); continue }
    mirrored.add(m.ts)
    if (!String(m.text || '').trim() || /^channel_(join|leave)$/.test(m.subtype || '')) continue
    const who = speakerOf(m, c)
    if (who.id && getConsumed(who.id).has(m.ts)) continue
    if (who.id && !m.thread_ts && activeRequests.has(JSON.stringify([c.channel, who.id])) && ![...activeRequests.get(JSON.stringify([c.channel, who.id]))].some(r => r.threadedOnly)) { mirrored.delete(m.ts); continue }
    if (!who.id) {
      if (m.bot_id || !m.user) continue
      const me = (await slack(c.token, 'auth.test').catch(e => { mirrored.delete(m.ts); threadVersions.delete(m.thread_ts); throw e })).user_id
      if (m.user !== me) continue
    }
    const tok = (who.id && toks.get(who.id)) || toks.values().next().value
    const text = `[슬랙 · ${who.name}] ${tidyText(m.text)}`.slice(0, MAX_OUT)
    try {
      await api('POST', `/api/rooms/${room}/aside`, { token: tok, body: { text, wakeCoordinator: true, clearPending: false } })
      log('슬랙 동기화 올림', room, who.name, `${text.length}자`)
    } catch (e) { mirrored.delete(m.ts); threadVersions.delete(m.thread_ts); log('슬랙 동기화 실패', e.message) }
  }
  if (mirrored.size > 2000) { const keep = [...mirrored].slice(-1000); mirrored.clear(); keep.forEach((k) => mirrored.add(k)) }
}

async function mirrorLoop() {
  for (;;) {
    try { await mirrorOnce() } catch (e) { log('슬랙 동기화 오류', e.message) }
    await sleep(MIRROR_MS)
  }
}

async function run() {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 })
  try {
    const old = Number(fs.readFileSync(LOCK, 'utf8'))
    if (old && old !== process.pid) { process.kill(old, 0); throw new Error(`이미 돌고 있습니다(pid ${old})`) }
  } catch (e) { if (e.message.startsWith('이미')) throw e }
  fs.writeFileSync(LOCK, String(process.pid), { mode: 0o600 })
  process.on('exit', () => { try { if (fs.readFileSync(LOCK, 'utf8') === String(process.pid)) fs.unlinkSync(LOCK) } catch {} })
  for (const g of ['SIGTERM', 'SIGINT']) process.on(g, () => process.exit(0))
  // 놓친 오류 하나로 다리 전체가 꺼지지 않게 기록만 하고 계속 돈다
  process.on('unhandledRejection', (e) => log('처리 안 된 오류(계속 실행)', e?.stack || e?.message || String(e)))
  process.on('uncaughtException', (e) => log('예외(계속 실행)', e?.stack || e?.message || String(e)))
  log('슬랙 단톡방 멀티봇 다리 시작')
  publishLoop()
  mirrorLoop()
  for (;;) {
    try {
      const { seats: got } = await api('GET', '/api/dots')
      for (const s of got) if (!seats.has(s.pid)) { seats.set(s.pid, true); seat(s) }
    } catch (e) { log('대화방 서버 연결 실패', e.cause?.code || e.message) }
    await sleep(3000)
  }
}

const cmd = process.argv[2]
if (process.argv[1] && process.argv[1].endsWith('dots-bridge.mjs')) {
  if (cmd === 'run') run().catch((e) => { log('멈춤', e.message); process.exit(1) })
  else if (cmd === 'status') {
    const c = sanitizeSlackCfg(rawCfg())
    if (!c.configured) console.log('슬랙 단톡방: 연결 안 됨')
    else {
      const labels = Object.values(c.bots).map((b) => b.label).join(', ')
      console.log(`슬랙 단톡방: ${c.channelName || c.channel} (${c.mode === 'dm' ? 'DM' : '채널'}) · 연결된 모델: ${labels}`)
    }
  } else console.log('사용법: node dots-bridge.mjs run | status')
}

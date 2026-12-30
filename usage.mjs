// 로컬 추가: Claude Code / Codex / Antigravity 5시간·7일 토큰 및 쿼터 사용량 집계.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FIVE_HOURS_MS = 5 * 3600 * 1000
const SEVEN_DAYS_MS = 7 * 86400 * 1000
const CACHE_TTL_MS = 45 * 1000
const CLAUDE_RL_FILE = path.join(process.env.AGENTTALK_HOME || path.join(os.homedir(), '.agenttalk'), 'claude-rate-limits.json')
const CLAUDE_PROBE_COOLDOWN_MS = 180 * 1000

let cache = { at: 0, data: null }
let inflight = null

function normPct(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  const p = v <= 1 ? v * 100 : v
  return Math.max(0, Math.min(100, Math.round(p)))
}

export function saveClaudeRateLimits(unifiedWindows) {
  if (!unifiedWindows || typeof unifiedWindows !== 'object') return null
  const f = unifiedWindows.five_hour || {}
  const s = unifiedWindows.seven_day || {}
  const u5 = normPct(f.utilization)
  const u7 = normPct(s.utilization)
  if (u5 === null && u7 === null) return null
  const data = {
    updatedAt: Date.now(),
    used5hPct: u5,
    resets5hMs: toEpochMs(f.resetsAt),
    used7dPct: u7,
    resets7dMs: toEpochMs(s.resetsAt),
  }
  try {
    fs.mkdirSync(path.dirname(CLAUDE_RL_FILE), { recursive: true, mode: 0o700 })
    const tmp = CLAUDE_RL_FILE + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, CLAUDE_RL_FILE)
  } catch {}
  return data
}

function findClaudeBin() {
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', 'claude.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'claude', 'claude.exe'),
  ]
  for (const p of candidates) {
    try { if (p && fs.statSync(p).isFile()) return p } catch {}
  }
  return 'claude'
}

function probeClaudeRateLimits() {
  return new Promise((resolve) => {
    const bin = findClaudeBin()
    execFile(bin, ['-p', 'ok', '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--tools', ''], { timeout: 25000, windowsHide: true, encoding: 'utf8', env: process.env }, (_err, stdout) => {
      let saved = null
      for (const line of String(stdout || '').split(/\r?\n/)) {
        if (!line.trim() || line.indexOf('rate_limit_event') === -1) continue
        try {
          const obj = JSON.parse(line)
          if (obj?.type === 'rate_limit_event' && obj.rate_limit_info?.unifiedWindows) {
            saved = saveClaudeRateLimits(obj.rate_limit_info.unifiedWindows)
          }
        } catch {}
      }
      resolve(saved)
    })
  })
}

async function readClaudeRateLimits(nowMs, force) {
  let saved = null
  try { saved = JSON.parse(fs.readFileSync(CLAUDE_RL_FILE, 'utf8')) } catch {}
  const age = saved?.updatedAt ? nowMs - saved.updatedAt : Infinity
  if (!saved || (force && age > CLAUDE_PROBE_COOLDOWN_MS)) {
    const probed = await probeClaudeRateLimits()
    if (probed) saved = probed
  }
  if (!saved) return { used5hPct: null, resets5hMs: null, expired5h: false, used7dPct: null, resets7dMs: null, expired7d: false }
  const expired5h = saved.resets5hMs != null && saved.resets5hMs <= nowMs
  const expired7d = saved.resets7dMs != null && saved.resets7dMs <= nowMs
  return {
    used5hPct: saved.used5hPct != null ? (expired5h ? 0 : saved.used5hPct) : null,
    resets5hMs: saved.resets5hMs ?? null,
    expired5h,
    used7dPct: saved.used7dPct != null ? (expired7d ? 0 : saved.used7dPct) : null,
    resets7dMs: saved.resets7dMs ?? null,
    expired7d,
  }
}

function toEpochMs(v) {
  if (v === null || v === undefined || v === '') return null
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null
    return v < 1e12 ? v * 1000 : v
  }
  if (typeof v === 'string') {
    const t = v.trim()
    if (!t) return null
    const n = Number(t)
    if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n
    const p = Date.parse(t)
    return Number.isNaN(p) ? null : p
  }
  return null
}

function posNum(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

function collectJsonl(dirPath, cutoffMs, out = []) {
  let entries
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    const full = path.join(dirPath, e.name)
    if (e.isDirectory()) {
      collectJsonl(full, cutoffMs, out)
    } else if (e.isFile() && e.name.endsWith('.jsonl')) {
      try {
        const st = fs.statSync(full)
        if (st.mtimeMs >= cutoffMs) out.push({ path: full, mtimeMs: st.mtimeMs })
      } catch {}
    }
  }
  return out
}

async function readClaudeUsage(nowMs, force = false) {
  const rl = await readClaudeRateLimits(nowMs, force)
  const cfgDir = (process.env.CLAUDE_CONFIG_DIR || '').trim() || path.join(os.homedir(), '.claude')
  const projDir = path.join(cfgDir, 'projects')
  try {
    if (!fs.statSync(projDir).isDirectory()) return { ...rl, tokens5h: null, tokens7d: null, ok: rl.used5hPct !== null || rl.used7dPct !== null }
  } catch {
    return { ...rl, tokens5h: null, tokens7d: null, ok: rl.used5hPct !== null || rl.used7dPct !== null }
  }

  const cut7 = nowMs - SEVEN_DAYS_MS
  const cut5 = nowMs - FIVE_HOURS_MS
  const files = collectJsonl(projDir, cut7)

  const msg7 = new Map()
  const msg5 = new Map()
  let extra7 = 0
  let extra5 = 0

  for (const f of files) {
    let raw = ''
    try {
      raw = fs.readFileSync(f.path, 'utf8')
    } catch {
      continue
    }
    for (const line of raw.split(/\r?\n/)) {
      if (!line || line.indexOf('"usage"') === -1) continue
      let obj
      try {
        obj = JSON.parse(line)
      } catch {
        continue
      }
      const ts = toEpochMs(obj?.timestamp)
      if (ts !== null && ts < cut7) continue
      const u = obj?.message?.usage
      if (!u || typeof u !== 'object') continue
      const tok =
        posNum(u.input_tokens) +
        posNum(u.output_tokens) +
        posNum(u.cache_creation_input_tokens) +
        posNum(u.cache_read_input_tokens)
      if (tok <= 0) continue

      const in5 = ts !== null ? ts >= cut5 : f.mtimeMs >= cut5
      const id = typeof obj?.message?.id === 'string' && obj.message.id.trim() ? obj.message.id.trim() : null
      if (id) {
        if (tok > (msg7.get(id) || 0)) msg7.set(id, tok)
        if (in5 && tok > (msg5.get(id) || 0)) msg5.set(id, tok)
      } else {
        extra7 += tok
        if (in5) extra5 += tok
      }
    }
  }

  let t7 = extra7
  for (const v of msg7.values()) t7 += v
  let t5 = extra5
  for (const v of msg5.values()) t5 += v

  return { ...rl, tokens5h: t5, tokens7d: t7, ok: true }
}

function readCodexUsage(nowMs) {
  const codexHome = (process.env.CODEX_HOME || '').trim() || path.join(os.homedir(), '.codex')
  const sessDir = path.join(codexHome, 'sessions')
  try {
    if (!fs.statSync(sessDir).isDirectory()) {
      return { used5hPct: null, resets5hMs: null, expired5h: false, used7dPct: null, resets7dMs: null, expired7d: false, tokens5h: null, tokens7d: null, ok: false }
    }
  } catch {
    return { used5hPct: null, resets5hMs: null, expired5h: false, used7dPct: null, resets7dMs: null, expired7d: false, tokens5h: null, tokens7d: null, ok: false }
  }

  const cut7 = nowMs - SEVEN_DAYS_MS
  const cut5 = nowMs - FIVE_HOURS_MS
  const files = collectJsonl(sessDir, cut7)
    .filter((f) => path.basename(f.path).startsWith('rollout-'))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)

  let latestRL = null
  let tokens5h = 0
  let tokens7d = 0

  for (const f of files) {
    let raw = ''
    try {
      raw = fs.readFileSync(f.path, 'utf8')
    } catch {
      continue
    }
    const lines = raw.split(/\r?\n/)
    let maxTokInFile = 0
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]
      if (!line || line.indexOf('"token_count"') === -1) continue
      let obj
      try {
        obj = JSON.parse(line)
      } catch {
        continue
      }
      const pl = obj?.payload
      if (!pl || pl.type !== 'token_count') continue

      if (!latestRL && pl.rate_limits && (pl.rate_limits.primary || pl.rate_limits.secondary)) {
        latestRL = { rl: pl.rate_limits, ts: toEpochMs(obj.timestamp) || f.mtimeMs }
      }
      const tu = pl.info?.total_token_usage
      if (tu && typeof tu === 'object') {
        const total = posNum(tu.input_tokens) + posNum(tu.output_tokens)
        if (total > maxTokInFile) maxTokInFile = total
      }
      if (latestRL && maxTokInFile > 0) break
    }
    if (maxTokInFile > 0) {
      tokens7d += maxTokInFile
      if (f.mtimeMs >= cut5) tokens5h += maxTokInFile
    }
  }

  let used5hPct = null
  let resets5hMs = null
  let expired5h = false
  let used7dPct = null
  let resets7dMs = null
  let expired7d = false

  if (latestRL?.rl) {
    const p = latestRL.rl.primary
    const s = latestRL.rl.secondary
    if (p && typeof p.used_percent === 'number' && Number.isFinite(p.used_percent)) {
      resets5hMs = toEpochMs(p.resets_at)
      expired5h = resets5hMs !== null && resets5hMs <= nowMs
      used5hPct = expired5h ? 0 : Math.round(p.used_percent)
    }
    if (s && typeof s.used_percent === 'number' && Number.isFinite(s.used_percent)) {
      resets7dMs = toEpochMs(s.resets_at)
      expired7d = resets7dMs !== null && resets7dMs <= nowMs
      used7dPct = expired7d ? 0 : Math.round(s.used_percent)
    }
  }

  return {
    used5hPct,
    resets5hMs,
    expired5h,
    used7dPct,
    resets7dMs,
    expired7d,
    tokens5h,
    tokens7d,
    ok: files.length > 0 || latestRL !== null,
  }
}

function findAgyBin() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe'),
    path.join(os.homedir(), 'AppData', 'Local', 'agy', 'bin', 'agy.exe'),
  ]
  for (const p of candidates) {
    try {
      if (p && fs.statSync(p).isFile()) return p
    } catch {}
  }
  return 'agy'
}

let lastAgyOk = null
function readAgyUsage() {
  return new Promise((resolve) => {
    const bin = findAgyBin()
    execFile(bin, ['usage'], { timeout: 35000, windowsHide: true, encoding: 'utf8', env: process.env }, (err, stdout) => {
      if (err || !stdout) {
        return resolve(lastAgyOk || { rem5hPct: null, resets5hMs: null, rem7dPct: null, resets7dMs: null, otherRem5hPct: null, otherRem7dPct: null, ok: false, err: err ? String(err.code || err.message).slice(0, 80) : 'empty' })
      }
      const out = {
        rem5hPct: null,
        resets5hMs: null,
        rem7dPct: null,
        resets7dMs: null,
        otherRem5hPct: null,
        otherRem7dPct: null,
        ok: false,
      }
      for (const rawLine of String(stdout).split(/\r?\n/)) {
        const cols = rawLine.split('\t').map((s) => s.trim())
        if (cols.length < 3) continue
        const [group, label, pctStr, resetStr] = cols
        const m = /^(\d+(?:\.\d+)?)%$/.exec(pctStr)
        if (!m) continue
        const pct = Math.round(Number(m[1]))
        const resetMs = resetStr ? toEpochMs(resetStr) : null
        if (/gemini/i.test(group)) {
          if (/five hour/i.test(label)) {
            out.rem5hPct = pct
            out.resets5hMs = resetMs
            out.ok = true
          } else if (/weekly/i.test(label)) {
            out.rem7dPct = pct
            out.resets7dMs = resetMs
            out.ok = true
          }
        } else if (/claude|gpt/i.test(group)) {
          if (/five hour/i.test(label)) out.otherRem5hPct = pct
          else if (/weekly/i.test(label)) out.otherRem7dPct = pct
        }
      }
      if (out.ok) lastAgyOk = out
      resolve(out.ok ? out : (lastAgyOk || out))
    })
  })
}

function agyCounts(now){
  let tokens5h=0,tokens7d=0,seen=false
  try{
    for(const line of fs.readFileSync(path.join(path.dirname(CLAUDE_RL_FILE),'agy-counts.jsonl'),'utf8').split('\n')){
      if(!line)continue
      try{
        const {at,total}=JSON.parse(line)
        if(!Number.isSafeInteger(total)||total<0||!Number.isFinite(at)||at>now)continue
        seen=true
        if(now-at<SEVEN_DAYS_MS)tokens7d+=total
        if(now-at<FIVE_HOURS_MS)tokens5h+=total
      }catch{}
    }
  }catch{}
  return seen?{tokens5h,tokens7d}:{tokens5h:null,tokens7d:null}
}
export async function getUsage(force = false) {
  const now = Date.now()
  if (!force && cache.data && now - cache.at < CACHE_TTL_MS) {
    return cache.data
  }
  if (inflight) return inflight
  inflight = (async () => {
    try {
      const [claude, codex, antigravity] = await Promise.all([
        readClaudeUsage(now, force),
        Promise.resolve().then(() => readCodexUsage(now)),
        readAgyUsage(),
      ])
      const data = { updatedAt: now, claude, codex, antigravity:{...antigravity,...agyCounts(Date.now())} }
      cache = { at: Date.now(), data }
      return data
    } finally {
      inflight = null
    }
  })()
  return inflight
}

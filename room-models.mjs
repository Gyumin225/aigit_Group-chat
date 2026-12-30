// 로컬 추가: 대화방에서 돌리는 도구(Claude Code·Codex·Antigravity)의 모델 고르기. 다리는 차례마다 읽으므로 바꾸면 다음 답부터 쓰인다
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { HOME } from './settings.mjs'

const FILE = path.join(HOME, 'room-models.json'), SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/, LV = ['low', 'medium', 'high', 'xhigh', 'max']
const EFFORT_SUFFIX_ID = /^(.+)-(low|medium|high|xhigh|max)$/i
const EFFORT_SUFFIX_NAME = /\s*\((Low|Medium|High|XHigh|Max)\)$/i
const KNOWN_AGY_VARIANTS = {
  'gemini-4-neon': ['low', 'medium', 'high', 'xhigh'],
  'gemini-4-carbon': ['low', 'medium', 'high'],
  'gemini-helium': ['low', 'medium', 'high', 'xhigh'],
  'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
  'claude-opus-5-5': ['low', 'medium', 'high'],
  'claude-sonnet-5-5': ['low', 'medium', 'high'],
}
const EFFORT_FALLBACK = {
  max: ['max', 'xhigh', 'high', 'medium', 'low'],
  xhigh: ['xhigh', 'high', 'medium', 'low'],
  high: ['high', 'medium', 'low', 'xhigh'],
  medium: ['medium', 'high', 'low', 'xhigh'],
  low: ['low', 'medium', 'high', 'xhigh'],
}

const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) || {} } catch { return {} } }
function normalizeAgy(model, effort) {
  const m = SAFE.test(model || '') ? model : ''
  const e = LV.includes(effort) ? effort : ''
  const hit = EFFORT_SUFFIX_ID.exec(m)
  if (hit) return { model: hit[1], effort: e || hit[2].toLowerCase() }
  return { model: m, effort: e }
}
export function pick(tool) {
  const c = read()[tool] || {}
  if (tool === 'antigravity') return normalizeAgy(c.model, c.effort)
  return { model: SAFE.test(c.model || '') ? c.model : '', effort: LV.includes(c.effort) ? c.effort : '' }
}

let agy = { at: 0, list: [], variants: {} }
function parseAgyModels(stdout) {
  const list = [], seen = new Set(), variants = {}
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const cols = line.split('\t')
    if (cols.length < 2) continue
    const rawId = cols[0].trim(), rawName = cols[1].trim()
    if (!SAFE.test(rawId) || !rawName) continue
    const idHit = EFFORT_SUFFIX_ID.exec(rawId)
    if (idHit) {
      const baseId = idHit[1], eff = idHit[2].toLowerCase()
      const baseName = rawName.replace(EFFORT_SUFFIX_NAME, '').trim() || baseId
      if (!variants[baseId]) variants[baseId] = {}
      variants[baseId][eff] = rawId
      if (!seen.has(baseId)) { seen.add(baseId); list.push({ id: baseId, name: baseName }) }
    } else if (!seen.has(rawId)) {
      seen.add(rawId)
      list.push({ id: rawId, name: rawName })
    }
  }
  return { list, variants }
}
const agyModels = (bin) => new Promise((ok) => {
  if (!bin) return ok([])
  if (agy.list.length && Date.now() - agy.at < 10 * 60e3) return ok(agy.list)
  execFile(bin, ['models'], { timeout: 40000, windowsHide: true }, (_e, out) => {
    const parsed = parseAgyModels(out)
    if (parsed.list.length) agy = { at: Date.now(), list: parsed.list, variants: parsed.variants }
    ok(parsed.list.length ? parsed.list : agy.list)
  })
})
export function resolveAgyArgs(c = pick('antigravity')) {
  const { model, effort } = normalizeAgy(c.model, c.effort)
  if (!model) return effort ? ['--effort', effort] : []
  const cachedMap = agy.variants[model]
  const knownList = KNOWN_AGY_VARIANTS[model]
  if (cachedMap || knownList) {
    const desired = effort || 'medium'
    const order = EFFORT_FALLBACK[desired] || [desired, 'medium', 'high', 'low']
    for (const lv of order) {
      if (cachedMap && cachedMap[lv]) return ['--model', cachedMap[lv]]
      if (!cachedMap && knownList && knownList.includes(lv)) return ['--model', `${model}-${lv}`]
    }
  }
  return ['--model', model, ...(effort ? ['--effort', effort] : [])]
}

function codexModels() { try { return JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json'), 'utf8')).models.filter((m) => m.visibility === 'list' && SAFE.test(m.slug)).map((m) => ({ id: m.slug, name: m.display_name || m.slug })) } catch { return [] } }
export async function list(which) {
  const out = []
  if (which('claude')) out.push({ tool: 'claude', name: 'Claude Code', models: [['claude-opus-5-6', 'Opus 5.6'], ['claude-opus-5-5', 'Opus 5.5'], ['claude-sonnet-5-6', 'Sonnet 5.6'], ['claude-sonnet-5-5', 'Sonnet 5.5'], ['opus', 'Opus (최신)'], ['sonnet', 'Sonnet (최신)'], ['haiku', 'Haiku (최신)'], ['fable', 'Fable (최신)']].map(([id, name]) => ({ id, name })), efforts: LV, ...pick('claude') })
  if (which('codex')) out.push({ tool: 'codex', name: 'Codex', models: codexModels(), efforts: LV, ...pick('codex') })
  if (which('agy')) out.push({ tool: 'antigravity', name: 'Antigravity', models: await agyModels(which('agy')), efforts: LV, ...pick('antigravity') })
  return out
}
export async function save(which, tool, model, effort) {
  const t = (await list(which)).find((x) => x.tool === tool); if (!t) throw new Error('모델을 바꿀 수 없는 도구입니다')
  let nextModel = model || '', nextEffort = effort || ''
  if (tool === 'antigravity') { const n = normalizeAgy(nextModel, nextEffort); nextModel = n.model; nextEffort = n.effort }
  if (nextModel && !t.models.some((m) => m.id === nextModel)) throw new Error('목록에 없는 모델입니다')
  if (nextEffort && !t.efforts.includes(nextEffort)) throw new Error('쓸 수 없는 생각 깊이입니다')
  const j = read(); j[tool] = { model: nextModel, effort: nextEffort }; fs.writeFileSync(FILE + '.tmp', JSON.stringify(j, null, 2), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE)
  return list(which)
}

// 로컬 추가(2026-12-30): 웹 에이전트(닷츠·피클·뮤즈)가 방의 작업 폴더를 읽기 전용으로 본다. 쓰기 기능은 없다.
// 경로 검사는 modelcontextprotocol/servers의 filesystem 서버를 따랐다: 진짜 경로(realpath)가 폴더 안일 때만, 링크·대체 스트림(:)·장치 이름·끝의 점/공백은 거절.
// 방에 작업 폴더를 직접 지정한 경우에만 열린다(기본 폴더는 열지 않음). 폴더 맨 위의 .aigit-ignore에 한 줄에 하나씩 적은 경로는 숨긴다.
import fsp from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
const PAGE = 30000, MAX_TEXT = 8 * 1024 * 1024, MAX_DOC = 32 * 1024 * 1024
const PY = process.env.AIGIT_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const BADNAME = /^[.~ ]|[. ]$|[<>:"/\\|?*\x00-\x1f]|^(con|aux|nul|prn|com\d|lpt\d)(\.|$)|secret|token|password|passwd|credential|api[_-]?key|appkey|private|holdings|portfolio\.|account|계좌|비밀번호|^(node_modules|venv|__pycache__)$|^id_(rsa|ed25519|ecdsa|dsa)|\.(pem|key|pfx|p12|kdbx|jks|keystore|env|sqlite3?|db|db-wal|db-shm|log|bak|ovpn|ppk|der|crt|cer|gpg|asc|lnk)$/i
const TEXT = /\.(md|txt|csv|tsv|json|jsonl|py|js|ts|jsx|tsx|mjs|css|html|sql|ya?ml|toml|xml|rst|svg|vue|go|rs|java|kt|c|cpp|h|r|bat|ps1|sh|ics|ipynb)$/i
const DOC = /\.(pdf|xlsx|xlsm|png|jpe?g|webp|gif|zip)$/i
const HIDE = '[비밀 값으로 보여 가림]'
const no = (m) => { throw new Error(m) }
const slow = (p) => { let t; return Promise.race([p, new Promise((_, x) => { t = setTimeout(() => x(new Error('파일을 여는 데 너무 오래 걸립니다(클라우드 전용 파일일 수 있음)')), 15000) })]).finally(() => clearTimeout(t)) }

const cache = new Map()
async function rulesOf(root) {   // 숨길 경로와, 키 파일에 적힌 값(다른 파일에 섞여 있어도 가린다)
  const c = cache.get(root); if (c && Date.now() - c.at < 30000) return c
  const hide = [], vals = new Set()
  try { for (const l of (await fsp.readFile(path.join(root, '.aigit-ignore'), 'utf8')).split(/\r?\n/)) { const s = l.trim().replace(/\\/g, '/').replace(/^\.?\/+|\/+$/g, ''); if (s && !s.startsWith('#')) hide.push(s.toLowerCase()) } } catch (e) { if (e.code !== 'ENOENT') throw e }
  const dirs = [root]; for (const e of await fsp.readdir(root, { withFileTypes: true })) if (e.isDirectory() && !/^(\.git|node_modules)$/.test(e.name)) dirs.push(path.join(root, e.name))
  for (const d of dirs) for (const n of await fsp.readdir(d).catch(() => [])) if (/^\.env|\.env$|^api_?keys?\.(txt|json)$/i.test(n) && !/example|sample/i.test(n)) {
    const s = await fsp.readFile(path.join(d, n), 'utf8').catch(() => ''); for (const l of s.split(/\r?\n/)) for (const m of l.replace(/^\s*(export\s+)?["']?[\w-]+["']?\s*[:=]\s*/, '').matchAll(/[A-Za-z0-9_\-+/=.]{12,}/g)) vals.add(m[0]) }
  const o = { at: Date.now(), hide, vals: [...vals] }; cache.set(root, o); return o
}
const hidden = (rel, rules) => { const l = rel.toLowerCase(); return rules.hide.some((h) => l === h || l.startsWith(h + '/')) }
function redact(t, rules) {
  if (/-----BEGIN [A-Z ]*PRIVATE KEY/.test(t)) no('비밀 키가 든 파일은 열 수 없습니다')
  for (const v of rules.vals) t = t.split(v).join(HIDE)
  return t.replace(/((?:api[_-]?key|app[_-]?key|(?:app|client)?[_-]?secret(?:[_-]?key)?|passw(?:or)?d|비밀번호|(?:access|refresh|auth|bot)[_-]?token)["']?\s*[:=]\s*["']?)([^\s"',;)]{8,})/gi, (_, a) => a + HIDE)
    .replace(/\b(sk-[\w-]{20,}|xox[a-z]-[\w-]{10,}|gh[pousr]_\w{20,}|AKIA[0-9A-Z]{16}|agi_[\w-]{40,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})/g, HIDE)
    .replace(/(?<!\d)\d{6}-[1-8]\d{6}(?!\d)/g, HIDE)   // 주민등록번호 꼴
}
export const folderOf = (r) => (r.workspace && r.status !== 'done' && !r.archived ? path.basename(r.workspace) : null)
async function locate(r, rel) {
  if (!folderOf(r)) no('이 방에는 지정된 작업 폴더가 없습니다. 방 주인이 방 설정에서 작업 폴더를 정하면 열립니다')
  const root = await slow(fsp.realpath(r.workspace)), rules = await slow(rulesOf(root)), parts = String(rel || '').replace(/\\/g, '/').split('/').filter((x) => x && x !== '.')
  if (parts.length > 40 || parts.some((n) => n.length > 200 || BADNAME.test(n)) || hidden(parts.join('/'), rules)) no('열 수 없는 경로입니다')
  const f = path.join(root, ...parts); let real; try { real = await slow(fsp.realpath(f)) } catch (e) { if (e.code) no('없는 파일입니다'); throw e }
  if (path.relative(f.toLowerCase(), real.toLowerCase()) !== '') no('열 수 없는 경로입니다')   // 링크·정션을 거치면 거절
  const s = await slow(fsp.lstat(real)); if (s.isSymbolicLink() || !(s.isDirectory() || (s.isFile() && s.nlink === 1))) no('열 수 없는 경로입니다')
  return { root, rules, f: real, s, rel: parts.join('/') }
}
const entries = async (dir, rel, rules) => (await slow(fsp.readdir(dir, { withFileTypes: true }))).filter((e) => (e.isDirectory() || e.isFile()) && !BADNAME.test(e.name) && !hidden(rel ? rel + '/' + e.name : e.name, rules)).sort((a, b) => b.isDirectory() - a.isDirectory() || a.name.localeCompare(b.name))

export async function listFiles(r, rel) {
  const x = await locate(r, rel); if (!x.s.isDirectory()) no('폴더가 아닙니다')
  const es = await entries(x.f, x.rel, x.rules), items = []
  for (const e of es.slice(0, 500)) { if (e.isDirectory()) { items.push({ name: e.name + '/' }); continue } const s = await fsp.lstat(path.join(x.f, e.name)).catch(() => null); if (s && s.nlink === 1) items.push({ name: e.name, size: s.size, modified: s.mtime.toISOString() }) }
  return { folder: folderOf(r), path: x.rel, items, ...(es.length > 500 ? { more: es.length - 500 } : {}) }
}
let jobs = 0
const helper = (buf, ext, inside, page, sheet) => new Promise((ok, x) => {
  if (jobs >= 2) return x(new Error('문서를 여는 중입니다. 잠시 뒤 다시 해 주세요')); jobs++
  const c = execFile(PY, ['-I', path.join(import.meta.dirname, 'aigit-preview.py'), ext, inside, String(page), String(sheet)], { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 25000 }, (e, out) => { jobs--; if (e) return x(new Error('문서를 열지 못했습니다(암호·형식·쪽 번호를 확인하세요)')); try { ok(JSON.parse(out)) } catch (y) { x(y) } })
  c.stdin.on('error', () => {}); c.stdin.end(buf)
})
export async function readFile(r, rel, { page = 0, sheet = 0, inside = '', image = false } = {}) {
  page = Number(page) || 0; sheet = Number(sheet) || 0; inside = String(inside || '')
  if (!Number.isInteger(page) || page < 0 || !Number.isInteger(sheet) || sheet < 0 || !/^(\d{1,4}(,\d{1,4}){0,4})?$/.test(inside)) no('쪽 번호가 맞지 않습니다')
  const x = await locate(r, rel); if (!x.s.isFile()) no('파일이 아닙니다')
  const isText = TEXT.test(x.f), isDoc = DOC.test(x.f); if (!isText && !isDoc) no('볼 수 없는 형식입니다')
  if (x.s.size > (isText ? MAX_TEXT : MAX_DOC)) no('파일이 너무 큽니다')
  const h = await slow(fsp.open(x.f, 'r')); let buf; try { const s = await h.stat(); if (s.ino !== x.s.ino || s.dev !== x.s.dev || s.nlink !== 1) no('파일이 바뀌었습니다. 다시 해 주세요'); buf = await slow(h.readFile()) } finally { await h.close() }
  const base = { path: x.rel, size: x.s.size, modified: x.s.mtime.toISOString(), page }
  if (isText) {
    let t; try { t = new TextDecoder('utf-8', { fatal: true }).decode(buf) } catch { t = new TextDecoder('euc-kr').decode(buf) }
    t = redact(t, x.rules); return { ...base, pages: Math.max(1, Math.ceil(t.length / PAGE)), text: t.slice(page * PAGE, (page + 1) * PAGE) }
  }
  const v = await helper(buf, path.extname(x.f).toLowerCase(), inside, page, sheet), out = { ...base, pages: v.count || 1 }
  if (v.trail?.length) out.inside = v.trail
  if (v.items) out.items = v.items.map(([i, n, size]) => ({ inside: inside ? `${inside},${i}` : String(i), name: n, size }))
  if (v.sheets) Object.assign(out, { sheets: v.sheets, sheet, rows: JSON.parse(redact(JSON.stringify(v.rows || []), { vals: x.rules.vals })) })
  if (v.text != null) out.text = redact(v.text, x.rules)
  if (v.image) { if (image || v.text == null) out.image = v.image; else out.note = '글자가 비어 있거나 모양이 필요하면 image를 켜서 쪽 그림을 받으세요' }
  if (v.unsupported) out.note = '볼 수 없는 형식입니다'
  return out
}
export async function findFiles(r, word, rel) {
  const q = String(word || '').trim().toLowerCase(); if (q.length < 2) no('두 글자 이상으로 찾아 주세요')
  const x = await locate(r, rel); if (!x.s.isDirectory()) no('폴더가 아닙니다')
  const end = Date.now() + 12000, hits = [], todo = [[x.f, x.rel]]; let seen = 0, partial = false
  while (todo.length && hits.length < 60) {
    if (Date.now() > end || seen > 5000) { partial = true; break }
    const [dir, dr] = todo.shift(); let es; try { es = await entries(dir, dr, x.rules) } catch { partial = true; continue }
    for (const e of es) {
      const er = dr ? dr + '/' + e.name : e.name, f = path.join(dir, e.name)
      if (e.name.toLowerCase().includes(q) && hits.length < 60) hits.push({ path: er })
      if (e.isDirectory()) { todo.push([f, er]); continue }
      seen++; if (!TEXT.test(e.name) || hits.length >= 60 || Date.now() > end) continue
      try { const s = await fsp.lstat(f); if (!s.isFile() || s.nlink !== 1 || s.size > 1024 * 1024) continue
        const ls = redact(await slow(fsp.readFile(f, 'utf8')), x.rules).split('\n'); let n = 0
        for (let i = 0; i < ls.length && n < 5 && hits.length < 60; i++) if (ls[i].toLowerCase().includes(q)) { hits.push({ path: er, line: i + 1, text: ls[i].trim().slice(0, 240) }); n++ } } catch { }
    }
  }
  return { word: q, hits, ...(partial || hits.length >= 60 ? { partial: true } : {}) }
}

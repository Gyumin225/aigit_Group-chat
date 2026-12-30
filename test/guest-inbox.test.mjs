import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn, spawnSync } from 'node:child_process'
const D = path.resolve(import.meta.dirname, '..'), nap = (ms) => new Promise((k) => setTimeout(k, ms))
test('새 글 대기 창구', { timeout: 60000 }, async () => {
  const H = fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-i-')), PORT = 48885, B = `http://127.0.0.1:${PORT + 20}`
  fs.writeFileSync(path.join(H, 'web.json'), JSON.stringify({ on: true, url: B + '/', guests: [] }))
  const env = { ...process.env, AGENTTALK_HOME: H, AGENTTALK_NO_OFFICE: '1', AGENTTALK_NO_AUTOUPDATE: '1', AGENTTALK_LOCAL_PEERS: 'python', AGENTTALK_PORT: String(PORT) }
  const mk = (g) => { const o = path.join(H, g + '.key'), r = spawnSync(process.execPath, [path.join(D, 'guest-inbox-key.mjs'), g, o], { env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); assert.ok(!r.stdout.includes('agi_')); return fs.readFileSync(o, 'utf8').trim() }
  const key = mk('muse'), pk = mk('pickle')
  const sv = spawn(process.execPath, [path.join(D, 'server.mjs')], { env, stdio: ['ignore', 'ignore', 'inherit'] })
  try {
    for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/hello`); break } catch { await nap(100) } }
    const own = fs.readFileSync(path.join(H, 'owner.token'), 'utf8').trim()
    const api = async (m, p, b) => (await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: m, headers: { 'x-agenttalk': own }, body: b && JSON.stringify(b) })).json()
    const g = async (p, k = key, b) => { const r = await fetch(B + '/inbox/' + p, { method: b ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + k }, body: b && JSON.stringify(b) }); return { st: r.status, ...(await r.json()) } }
    const room = await api('POST', 'rooms', { kind: 'chat', who: [{ machine: 'web', key: 'web:muse' }, { machine: 'web', key: 'web:pickle' }] }), id = room.id || room.room?.id; assert.ok(id, JSON.stringify(room))
    const other = await api('POST', 'rooms', { kind: 'chat', who: [{ machine: 'web', key: 'web:pickle' }] }), oid = other.id || other.room?.id
    const WD = path.join(H, 'proj'); fs.mkdirSync(WD); fs.writeFileSync(path.join(WD, 'a.md'), 'FILE OK'); const ws = await api('POST', `rooms/${id}/workspace`, { workspace: WD }); assert.ok(!ws.error, ws.error)
    assert.equal((await g(`files?room=${id}`)).items[0].name, 'a.md'); assert.equal((await g(`file?room=${id}&path=a.md`)).text, 'FILE OK'); assert.equal((await g(`file?room=${id}&path=../web.json`)).st, 400); assert.equal((await g(`files?room=${oid}`)).st, 404); assert.equal((await g(`files?room=${oid}`, pk)).st, 400); assert.equal((await g(`files?room=${id}`, 'agi_' + 'x'.repeat(43))).st, 401)
    const own_say = async (text) => { const r = await api('POST', `rooms/${id}/tell`, { text }); assert.ok(!r.error, r.error) }
    assert.equal((await g('watch', 'agi_' + 'x'.repeat(43))).st, 401)
    assert.equal((await g('watch?wait=0')).wake, false)
    const st = async () => { const v = await api('GET', `rooms/${id}`), p = v.people.find((x) => x.harness === 'muse'); return { ...v.progress[p.id], typing: v.typing.includes(p.id) } }
    assert.equal((await st()).typing, false)
    // 기다리는 중에 글이 오면 바로 풀린다
    const t0 = Date.now(), w = g('watch?wait=20'); await nap(1000); await own_say('@뮤즈 (웹) 안녕'); const hit = await w, ms = Date.now() - t0 - 1000
    assert.equal(hit.wake, true); assert.ok(ms < 1500, ms + 'ms'); console.log('깨움까지', ms, 'ms')
    assert.equal((await g('watch?wait=0')).wake, false, '한 글에 한 번만 깨움')
    assert.equal((await g('watch?wait=0', pk)).wake, false, '남을 부른 글에는 안 깨움')
    let z = await st(); assert.match(z.label, /읽으러/); assert.ok(z.typing && !z.wait)
    const rd = await g('read'); assert.equal(rd.rooms[0].room, id); assert.equal(rd.rooms[0].messages.at(-1).text, '@뮤즈 (웹) 안녕'); assert.equal(rd.rooms[0].messages.at(-1).owner, true)
    assert.match((await st()).label, /답 작성/); await g(`file?room=${id}&path=a.md`); assert.match((await st()).label, /파일 읽는 중: a\.md/)
    await g('say', key, { room: id, text: '접수', more: true }); assert.match((await st()).label, /이어가는/)
    assert.equal((await g('read')).rooms.length, 0, '읽은 글은 임대 중')
    assert.equal((await g('say', key, { room: oid, text: 'x' })).st, 404, '초대 안 된 방')
    // 파이썬 도우미로 답하고, 이어지는 글도 바로 받는다
    const py = (a, input) => new Promise((ok) => { const c = spawn('python', ['-I', path.join(D, 'aigit_inbox.py'), ...a], { env: { ...process.env, AIGIT_URL: B, AIGIT_KEY: key } }); let o = ''; c.stdout.on('data', (d) => (o += d)); c.on('exit', (code) => ok({ code, o })); c.stdin.end(input || '') })
    assert.equal((await py(['say', id], '답입니다 ✅')).code, 0)
    assert.equal((await st()).typing, false, '답하면 표시가 사라짐')
    assert.match((await py(['file', id, 'a.md'])).o, /FILE OK/); assert.equal((await st()).typing, false)
    const c1 = py(['check']); await nap(1200); await own_say('모두에게'); assert.equal((await c1).code, 0)
    { const v = await api('GET', `rooms/${id}`), p = v.people.find((x) => x.harness === 'pickle'); assert.equal(v.progress[p.id].wait, true); assert.match(v.progress[p.id].label, /기다리는/) }
    assert.equal((await g('watch?wait=0', pk)).wake, true, '아무도 안 부른 주인 글은 모두 깨움')
    const full = JSON.stringify(JSON.parse(fs.readFileSync(path.join(H, 'rooms', id + '.json')))); assert.ok(full.includes('답입니다 ✅'))
    assert.ok(!fs.readFileSync(path.join(H, 'guest-inbox.json'), 'utf8').includes(key))
    const k2 = mk('muse'); assert.equal((await g('watch')).st, 401, '옛 열쇠 무효'); assert.equal((await g('watch', k2)).st, 200)
  } finally { sv.kill(); await nap(300); fs.rmSync(H, { recursive: true, force: true }) }
})

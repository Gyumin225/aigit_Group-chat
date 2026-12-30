import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { execFileSync } from 'node:child_process'
import { listFiles, readFile, findFiles } from '../guest-files.mjs'
const PY = process.env.AIGIT_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
test('작업 폴더 읽기 전용', { timeout: 60000 }, async () => {
  const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aigit-f-'))), W = path.join(T, '프로젝트'), O = path.join(T, 'outside'); fs.mkdirSync(path.join(W, '보고서'), { recursive: true }); fs.mkdirSync(path.join(W, '개인'));fs.mkdirSync(O)
  const w = (f, s) => fs.writeFileSync(path.join(W, f), s), VAL = 'Zx9Qw8Er7Ty6Ui5Op4'
  fs.writeFileSync(path.join(O, 'o.txt'), 'OUTSIDE'); w('.env', 'MY_THING=' + VAL); w('메모.md', '# 계획\n매출 목표 100'); w('보고서/a.csv', '이름,번호\n홍길동,900101-1234567'); w('app.py', `x = "${VAL}"\napi_key = "abcdefgh12345678"\nprint(1)`)
  w('api_keys.txt', 'k'); w('data.db', 'x'); w('개인/세금.md', '매출 목표'); w('.aigit-ignore', '개인/\n'); w('k.txt', '-----BEGIN RSA PRIVATE KEY-----\nabc'); w('big.md', 'ㄱ'.repeat(70000))
  fs.writeFileSync(path.join(W, 'cp949.txt'), Buffer.from('b0a1b3aa', 'hex'))
  fs.symlinkSync(O, path.join(W, 'jump'), 'junction'); fs.linkSync(path.join(O, 'o.txt'), path.join(W, 'hard.txt'))
  execFileSync(PY, ['-I', '-c', "import sys,openpyxl,pymupdf\nw=openpyxl.Workbook();w.active['A1']='sales';w.active['B1']=42;w.save(sys.argv[1]+'/t.xlsx')\nd=pymupdf.open();d.new_page().insert_text((50,50),'HELLO PDF');d.save(sys.argv[1]+'/t.pdf')", W])
  const r = { id: 'r', workspace: W, status: 'talking' }, bad = (p) => assert.rejects(p)
  try {
    const names = (await listFiles(r, '')).items.map((x) => x.name)
    for (const n of ['보고서/', '메모.md', 'app.py', 't.xlsx', 't.pdf']) assert.ok(names.includes(n), n)
    for (const n of ['.env', 'api_keys.txt', 'data.db', '개인/', 'jump', 'jump/', 'hard.txt', '.aigit-ignore']) assert.ok(!names.includes(n), '숨김 ' + n)
    assert.match((await readFile(r, '메모.md')).text, /매출 목표 100/); assert.equal((await readFile(r, 'cp949.txt')).text, '가나')
    const py = (await readFile(r, 'app.py')).text; assert.ok(!py.includes(VAL) && !py.includes('abcdefgh12345678') && py.includes('print(1)'), py)
    assert.ok(!(await readFile(r, '보고서/a.csv')).text.includes('1234567'))
    const b = await readFile(r, 'big.md', { page: 2 }); assert.equal(b.pages, 3); assert.equal(b.text.length, 10000)
    assert.deepEqual((await readFile(r, 't.xlsx')).rows[0], [1, 'sales', '42']); const pdf = await readFile(r, 't.pdf'); assert.match(pdf.text, /HELLO PDF/); assert.ok(!pdf.image); assert.ok((await readFile(r, 't.pdf', { image: true })).image)
    for (const p of ['../outside/o.txt', '..\\outside\\o.txt', 'jump/o.txt', 'hard.txt', '.env', 'api_keys.txt', '개인/세금.md', '개인', 'data.db', 'k.txt', '메모.md:x', '메모.md.', 'NUL', path.join(O, 'o.txt'), 'C:/Windows/win.ini', '\\\\localhost\\c$\\x', '.git/config']) await bad(readFile(r, p))
    await bad(listFiles(r, '..')); await bad(listFiles(r, 'jump')); await bad(listFiles({ ...r, workspace: '' }, ''))
    const f = await findFiles(r, '매출'); assert.deepEqual(f.hits.map((h) => h.path), ['메모.md']); assert.equal((await findFiles(r, VAL)).hits.length, 0); assert.equal((await findFiles(r, 't.pdf')).hits[0].path, 't.pdf')
  } finally { fs.rmSync(T, { recursive: true, force: true }) }
})

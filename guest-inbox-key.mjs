// 새 글 대기 창구 열쇠 만들기(로컬 추가): node guest-inbox-key.mjs <pickle|muse> <열쇠를 저장할 파일>. 열쇠는 화면에 찍지 않는다
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { webStore } from './webguest.mjs'
import { issueKey } from './guest-inbox.mjs'
const [gid, out] = process.argv.slice(2)
if (!['pickle', 'muse'].includes(gid) || !out) { console.error('쓰는 법: node guest-inbox-key.mjs <pickle|muse> <저장할 파일>'); process.exit(2) }
const HOME = process.env.AGENTTALK_HOME || path.join(os.homedir(), '.agenttalk'), W = webStore(HOME)
if (!W.read().guests.some((x) => x.id === gid)) W.add(gid)
if (!W.ready(W.read().guests.find((x) => x.id === gid))) W.newPass(gid)   // 창구 전용 손님은 웹 비밀번호를 쓰지 않는다
fs.writeFileSync(out, issueKey(HOME, W, gid) + '\n', { mode: 0o600 }); console.log('열쇠를 저장했습니다:', out)

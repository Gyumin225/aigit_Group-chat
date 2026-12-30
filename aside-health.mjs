// Aside CLI는 /health 응답이 늦으면 Aside가 꺼진 줄 알고 앱을 다시 실행해 새 탭을 만든다.
// 그래서 다리는 CLI를 부르기 전에 이것으로 먼저 확인하고, 준비되지 않았으면 부르지 않는다.
const URL_ = process.env.ASIDE_HEALTH_URL || 'http://127.0.0.1:21420/health'
const WAIT_MS = 3000, BACKOFF_MS = Number(process.env.ASIDE_BACKOFF_MS || 60000)
let blockedUntil = 0, pending = null
async function probe() {
  try {
    const r = await fetch(URL_, { signal: AbortSignal.timeout(WAIT_MS) })
    const j = await r.json().catch(() => null)
    return r.ok && j?.ready !== false
  } catch { return false }
}
export async function asideReady() {
  if (Date.now() < blockedUntil) return false
  pending ||= probe().finally(() => { pending = null })
  const ok = await pending
  if (!ok) blockedUntil = Date.now() + BACKOFF_MS
  return ok
}
export async function requireAside() {
  if (!await asideReady()) throw new Error('Aside가 응답하지 않아 건너뜀(새 탭 방지)')
}

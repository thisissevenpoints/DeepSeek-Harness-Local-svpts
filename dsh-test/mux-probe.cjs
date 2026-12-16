// 直接探测 dsh 宿主的 remote 事件流握手：token→cookie → WS /api/remote.mux → open $events → 等 ready 帧
// 用法：node dsh-test/mux-probe.cjs <port> [dsh日志路径（默认 desktop/dsh-web.log）]
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const req = createRequire(path.join(__dirname, '..', 'desktop', 'package.json'))
const WebSocket = req('ws')

const port = Number(process.argv[2] || 2180)
const logFile = process.argv[3] || path.join(__dirname, '..', 'desktop', 'dsh-web.log')
const log = fs.readFileSync(logFile, 'utf8')
const all = [...log.matchAll(new RegExp(`dsh web: http://127\\.0\\.0\\.1:${port}/\\?token=([A-Za-z0-9_-]+)`, 'g'))]
if (!all.length) { console.log('RESULT=NO_TOKEN'); process.exit(2) }
const token = all[all.length - 1][1]

function exchange() {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: `/?token=${token}`, method: 'GET' }, (res) => {
      res.resume()
      res.on('end', () => resolve((res.headers['set-cookie'] || []).map((s) => s.split(';')[0]).join('; ')))
    })
    r.on('error', reject)
    r.end()
  })
}

async function main() {
  const cookie = await exchange()
  console.log('cookie:', cookie ? 'ok' : 'MISSING')
  const t0 = Date.now()
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/remote.mux`, {
    headers: { Cookie: cookie, Origin: `http://127.0.0.1:${port}` },
  })
  const timer = setTimeout(() => { console.log('TIMEOUT after', Date.now() - t0, 'ms'); process.exit(2) }, 40000)
  ws.on('open', () => {
    console.log('ws open +' + (Date.now() - t0) + 'ms')
    ws.send(JSON.stringify({ type: 'open', streamId: 'probe-1', endpoint: '$events', payload: { args: {} } }))
    console.log('sent open +' + (Date.now() - t0) + 'ms')
  })
  ws.on('message', (data) => {
    clearTimeout(timer)
    console.log('message +' + (Date.now() - t0) + 'ms:', String(data).slice(0, 400))
    console.log('RESULT=READY')
    try { ws.close() } catch { /* ignore */ }
    process.exit(0)
  })
  ws.on('error', (e) => { console.log('ws error:', e.message); process.exit(3) })
  ws.on('close', (code) => { console.log('ws closed', code, '+' + (Date.now() - t0) + 'ms') })
}

main().catch((e) => { console.log('RESULT=THREW', e && e.message || e); process.exit(4) })

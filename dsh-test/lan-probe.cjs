// LAN 转发验证：申请授权 -> 带 LAN cookie 访问首页 -> WS 探测（与桌面壳 LAN 代理协议一致）
// 用法：node lan-probe.cjs <port> [host]（默认 127.0.0.1；可传本机局域网 IP）
const http = require('node:http')
const { createRequire } = require('node:module')
const req = createRequire('D:/alpha/DeepSeek-Harness-Local/desktop/package.json')
const WebSocket = req('ws')

const port = Number(process.argv[2])
const host = process.argv[3] || '127.0.0.1'

function httpReq(options) {
  return new Promise((resolve, reject) => {
    const r = http.request(options, (res) => {
      let body = ''
      res.on('data', (d) => { body += d })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
    })
    r.on('error', reject)
    r.end()
  })
}

async function main() {
  if (!port) { console.log('RESULT=NO_PORT'); process.exit(2) }
  const apply = await httpReq({ host, port, path: '/__lan_apply', method: 'POST' })
  console.log('apply POST /__lan_apply ->', apply.status)
  const cookie = (apply.headers['set-cookie'] || []).map((s) => s.split(';')[0]).join('; ')
  console.log('lan cookie:', cookie ? 'received' : 'MISSING')
  const root = await httpReq({ host, port, path: '/', headers: { cookie } })
  console.log('authorized GET / ->', root.status, 'len', root.body.length)
  await new Promise((resolve) => {
    const ws = new WebSocket(`ws://${host}:${port}/api/remote.mux`, { headers: { Cookie: cookie } })
    const t = setTimeout(() => { console.log('ws: TIMEOUT'); resolve() }, 8000)
    ws.on('open', () => { clearTimeout(t); console.log('ws: OPEN'); ws.close(); resolve() })
    ws.on('error', (e) => { clearTimeout(t); console.log('ws: ERROR ' + e.message); resolve() })
  })
  const ok = apply.status === 200 && root.status === 200
  console.log(ok ? 'RESULT=LAN-HTTP-OK' : 'RESULT=LAN-HTTP-BAD')
  process.exit(ok ? 0 : 1)
}

main().catch((e) => { console.log('RESULT=THREW ' + (e && e.message || e)); process.exit(3) })

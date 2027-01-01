/**
 * DeepSeek Harness 托盘应用（看门狗 + 桌面壳，单一进程，2026-08-16 深夜重构）
 * - 常驻系统托盘：后台 dsh 服务由本进程唯一托管（健康巡检/子进程存活判定/崩溃重启）
 * - 托盘左键或菜单"打开 DeepSeek Harness"：打开/聚焦应用窗口（关窗回到托盘，后台不停）
 * - 托盘菜单"退出（停止后台服务）"或停止脚本：显式退出才停后台
 * - 启动脚本双击时若已在运行：通过 second-instance 事件直接唤起窗口
 * - DSH 端口已有外部实例：仅监控不接管也不杀；外部实例退出后自动拉起自己的实例
 * - Web 端口启动时实测选定（候选表见 WEB_PORT_CANDIDATES）：Windows 动态保留段漂移后自动换端口
 * - 停止信号：desktop\watchdog.stop 文件出现 → 清理自己拉起的实例 → 退出（停止脚本兼容）
 * - watchdog.pid：本进程 pid（停止脚本兜底清理用）
 * - 测试钩子：DSH_DESKTOP_SMOKE=1（烟测后停后台退出）、DSH_DESKTOP_AUTOQUIT=1（加载后仅退出、不停后台）、
 *   DSH_DESKTOP_AUTOCLICKRESTART=1（点击顶栏"彻底重启"；重启后的实例确认后台拉起后退出——闭环验证）
 * - 日志：desktop\watchdog.log（看门狗）、desktop\shell.log（壳）；dsh 输出：desktop\dsh-web.log
 */
const { app, BrowserWindow, Tray, Menu, dialog } = require('electron')

// 防御：ELECTRON_RUN_AS_NODE 被设为 1 或空串都会进入纯 Node 模式（app 为 undefined）。
// 启动脚本已用 $env:VAR=$null 彻底删除该变量，此处兜底给出明确错误。
if (!app) {
  try {
    // fs 在下方才 require：此处单独引入，确保日志一定写入
    require('node:fs').appendFileSync(require('node:path').join(__dirname, 'shell.log'),
      `[${new Date().toISOString()}] FATAL: electron running in node mode (ELECTRON_RUN_AS_NODE set). Remove the env var and retry.\n`)
  } catch { /* ignore */ }
  process.exit(1)
}
const { spawn, spawnSync } = require('node:child_process')
const http = require('node:http')
const net = require('node:net')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

// 路径基于脚本位置推导（项目根 = desktop 的上级），支持任意部署位置；
// DSH_REPO_DIR / DSH_HOME 环境变量可覆盖；HOME_LOC_FILE 记录迁移后的工作区位置
const ROOT_DIR = path.resolve(__dirname, '..')
const REPO_DIR = process.env.DSH_REPO_DIR || path.join(ROOT_DIR, 'deepseek-harness')
const HOME_LOC_FILE = path.join(__dirname, 'home-location.json')
let DSH_HOME_DIR = process.env.DSH_HOME || path.join(ROOT_DIR, 'dsh-home')
try {
  const loc = JSON.parse(fs.readFileSync(HOME_LOC_FILE, 'utf8'))
  if (loc && loc.home) DSH_HOME_DIR = loc.home // 迁移后的工作区位置
} catch { /* 无迁移记录，用默认位置 */ }
// —— Web 端口（运行时选定）——
// Windows 的动态保留段（Hyper-V/WSL 等预约）会随重启漂移，落进保留段的端口 listen 会
// 直接 EACCES（曾 3080 被 2993-3092 覆盖、2026-09-16 3180 又被 3171-3270 覆盖），
// 表现为 dsh 反复启动失败、看门狗放弃重启。故启动时按候选表实测绑定，跳过被保留/被占端口。
const WEB_PORT_CANDIDATES = [3180, 2180, 4180, 6180, 8180]
let webPort = WEB_PORT_CANDIDATES[0]
let WEB_URL = `http://127.0.0.1:${webPort}`
let WEB_PORT = String(webPort)
let launchToken = null // 上游 0.1.2 启动鉴权 token（从 dsh-web.log 解析）
let webAuthCookie = null // token→cookie 交换得到的会话 cookie（用于主进程探测与 LAN 代理）
const DIR = __dirname
const PID_FILE = path.join(DIR, 'watchdog.pid')
const STOP_FILE = path.join(DIR, 'watchdog.stop')
const WATCHDOG_LOG = path.join(DIR, 'watchdog.log')
const SHELL_LOG = path.join(DIR, 'shell.log')
const TRAY_ICON = path.join(DIR, 'tray.png')
const APP_ICON = path.join(DIR, 'app.ico') // 窗口/任务栏图标（与托盘同源生成）
const HEALTH_INTERVAL_MS = 5000
const BOOT_TIMEOUT_MS = 180000 // 子进程存活但迟迟不监听的兜底上限（3 分钟）
const MAX_CONSECUTIVE_FAILURES = 4
const SYS32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')
const IS_WIN = process.platform === 'win32'
const SMOKE = process.env.DSH_DESKTOP_SMOKE === '1'
const AUTOQUIT = process.env.DSH_DESKTOP_AUTOQUIT === '1'

function wlog(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`
  try { fs.appendFileSync(WATCHDOG_LOG, line) } catch { /* 日志尽力而为 */ }
}
function slog(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`
  try { fs.appendFileSync(SHELL_LOG, line) } catch { /* 日志尽力而为 */ }
}

// —— 单实例：userData 隔离到本目录，避免与其它未打包 Electron 应用共用锁 ——
// DSH_DESKTOP_USERDATA 为测试钩子：允许并行测试实例拥有独立锁，不打扰正在运行的会话
app.setPath('userData', process.env.DSH_DESKTOP_USERDATA || path.join(DIR, 'electron-userdata'))
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => { openShellWindow() })
  app.whenReady().then(main).catch((err) => {
    wlog(`startup failed: ${err && err.stack ? err.stack : err}`)
    app.exit(1)
  })
}

// ================= 看门狗逻辑 =================
let dshChild = null
let owned = false
let lastSpawnAt = 0
let failures = 0

function pidAlive(pid) {
  try { process.kill(pid, 0); return true } catch { return false }
}

// 绑定实测端口状态：'free' 可用 | 'busy' 已有监听者 | 'reserved' Windows 保留段（EACCES）
// host 可指定：本机探测用 127.0.0.1，局域网转发端口须用 0.0.0.0（与真实监听地址一致才有意义）
function probeBind(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const srv = net.createServer()
    srv.once('error', (e) => {
      resolve(e && e.code === 'EADDRINUSE' ? 'busy' : 'reserved')
    })
    srv.once('listening', () => srv.close(() => resolve('free')))
    srv.listen(port, host)
  })
}

async function httpAlive(port) {
  try {
    await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(1500) })
    return true
  } catch { return false }
}

function setWebPort(p) {
  webPort = p
  WEB_URL = `http://127.0.0.1:${p}`
  WEB_PORT = String(p)
}

// 依次实测候选端口：可用即选定；被占用且确有 HTTP 服务 → 视为外部 dsh 实例（沿用"只监控不接管"）；
// 落进 Windows 保留段或非 HTTP 占用 → 试下一个。这样保留段漂移后后端仍能被拉起。
async function selectWebPort() {
  for (const p of WEB_PORT_CANDIDATES) {
    const state = await probeBind(p)
    if (state === 'free') {
      setWebPort(p)
      wlog(`web port selected: ${p} (bindable)`)
      return
    }
    if (state === 'busy') {
      if (await httpAlive(p)) {
        setWebPort(p)
        wlog(`web port ${p} already serving HTTP (external dsh instance), attaching`)
        return
      }
      wlog(`web port ${p} busy by a non-HTTP listener, trying next candidate`)
      continue
    }
    wlog(`web port ${p} reserved by Windows excluded range (EACCES), trying next candidate`)
  }
  setWebPort(WEB_PORT_CANDIDATES[0])
  wlog(`no bindable candidate found, falling back to ${WEB_PORT_CANDIDATES[0]}`)
}

function listenerPidOnWebPort() {
  try {
    // 端口后须为空白边界，避免 :2180 误匹配 :21800 这类临时端口
    const pat = new RegExp(`:${webPort}\\s`)
    if (IS_WIN) {
      const out = spawnSync(path.join(SYS32, 'netstat.exe'), ['-ano'], { encoding: 'utf8' }).stdout || ''
      const line = out.split(/\r?\n/).find((l) => pat.test(l) && /LISTENING/i.test(l))
      if (!line) return null
      const pid = parseInt(line.trim().split(/\s+/).pop(), 10)
      return Number.isInteger(pid) ? pid : null
    }
    // POSIX: lsof -t -i :<port>
    const out = spawnSync('lsof', ['-t', '-i', `:${webPort}`], { encoding: 'utf8' }).stdout || ''
    const pid = parseInt(out.trim().split(/\r?\n/)[0], 10)
    return Number.isInteger(pid) ? pid : null
  } catch {
    return null
  }
}

function killPid(pid) {
  if (!pid || !Number.isInteger(pid) || pid === process.pid) return
  if (IS_WIN) {
    try { spawnSync(path.join(SYS32, 'taskkill.exe'), ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* 尽力而为 */ }
  } else {
    try { process.kill(pid, 'SIGTERM') } catch { /* 尽力而为 */ }
  }
}

function killOwnedBackend() {
  // 双保险：先杀自己拉起的进程树，再按端口清掉可能漏网的孙进程（只清理自己拉起的）
  if (owned && dshChild && dshChild.pid) {
    wlog(`stopping dsh tree (pid ${dshChild.pid})`)
    killPid(dshChild.pid)
  }
  if (owned) {
    const lp = listenerPidOnWebPort()
    if (lp && lp !== (dshChild && dshChild.pid)) {
      wlog(`port fallback: killing leftover listener (pid ${lp})`)
      killPid(lp)
    }
  }
  dshChild = null
  owned = false
}

// TCP 端口探测：连接成功 = 已被占用（可能是外部实例或哑进程）
function portInUse(port) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1')
    const done = (v) => { try { s.destroy() } catch { /* ignore */ } resolve(v) }
    s.on('connect', () => done(true))
    s.on('error', () => done(false))
    setTimeout(() => done(false), 1000)
  })
}

// dsh 子进程环境：补回常见 pnpm 安装目录
// Windows Explorer 在合并 PATH 超过约 4095 字符时会静默丢弃整段用户级 PATH（见 HANDOVER §8-41），
// 双击启动的托盘应用若从 Explorer 继承到被截断的 PATH，`pnpm dsh web` 会报"找不到 pnpm"。
function dshChildEnv() {
  const env = { ...process.env, DSH_HOME: DSH_HOME_DIR }
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH'
  const sep = IS_WIN ? ';' : ':'
  const candidates = [
    process.env.PNPM_HOME ? path.join(process.env.PNPM_HOME, 'bin') : '',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'pnpm', 'bin') : '',
    process.env.APPDATA ? path.join(process.env.APPDATA, 'npm') : '',
  ].filter((d) => d && fs.existsSync(d))
  const current = String(env[pathKey] || '').split(sep).filter(Boolean)
  const known = new Set(current.map((p) => p.toLowerCase()))
  const prepend = candidates.filter((d) => !known.has(d.toLowerCase()))
  if (prepend.length) env[pathKey] = [...prepend, ...current].join(sep)
  return env
}

function startDsh() {
  const out = fs.openSync(path.join(DIR, 'dsh-web.log'), 'a')
  launchToken = null // 新进程 token 变化，重置以便重新解析
  webAuthCookie = null
  if (IS_WIN) {
    dshChild = spawn('cmd', ['/c', `pnpm dsh web --port ${webPort} --no-open`], {
      cwd: REPO_DIR,
      env: dshChildEnv(),
      windowsHide: true,
      stdio: ['ignore', out, out],
    })
  } else {
    // POSIX: 直接 spawn pnpm（detached 独立进程组，便于整组终止）
    dshChild = spawn('pnpm', ['dsh', 'web', '--port', String(webPort), '--no-open'], {
      cwd: REPO_DIR,
      env: dshChildEnv(),
      detached: true,
      stdio: ['ignore', out, out],
    })
  }
  dshChild.on('exit', (code) => wlog(`dsh child exited (code ${code})`))
  owned = true
  lastSpawnAt = Date.now()
  wlog(`spawned dsh (pid ${dshChild.pid})`)
}

// —— 上游 0.1.2 浏览器鉴权适配 ——
// dsh web 每次启动生成随机 launch token（URL 打印到 stdout，写入 dsh-web.log）：
//   / 无 token → 401；/?token=xxx → 303 + Set-Cookie（换到会话 cookie）
//   /api 与 WS /api/remote.mux 需会话 cookie + loopback/trusted Host。
// 壳必须：1) 用 --no-open 关掉自动开浏览器；2) 从日志解析 token 加载窗口；
// 3) 用 cookie 做主进程探测与局域网代理转发。
function readLaunchToken() {
  try {
    // dsh-web.log 为追加日志：取最后一次匹配（当前进程的 token 在文件末尾；match 取首个会拿到历史旧 token）
    const log = fs.readFileSync(path.join(DIR, 'dsh-web.log'), 'utf8')
    const all = [...log.matchAll(new RegExp(`dsh web: http://127\\.0\\.0\\.1:${webPort}/\\?token=([A-Za-z0-9_-]+)`, 'g'))]
    if (all.length) return all[all.length - 1][1]
  } catch { /* 日志可能尚未写入 */ }
  return null
}
function getLaunchToken() {
  // 不缓存：每次从日志读取最新 token（新进程 spawn 后可能追加新行，缓存会读到旧进程的过期 token）
  const t = readLaunchToken()
  if (t) launchToken = t
  return t
}
function webUrlWithToken() {
  const t = getLaunchToken()
  return t ? `http://127.0.0.1:${webPort}/?token=${t}` : WEB_URL
}
// token→cookie 交换：带 token 请求 /，捕获 Set-Cookie（authority 绑定 127.0.0.1:<webPort>）
// 注意：Node.js 的 fetch 遵循 WHATWG 规范，Set-Cookie 为 forbidden response-header，
// 无法通过 res.headers.get('set-cookie') 读取，必须用 http.request 手动获取。
async function ensureWebAuthCookie() {
  if (webAuthCookie) return true
  const t = getLaunchToken()
  if (!t) return false
  try {
    const sc = await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: webPort, path: '/?token=' + t, method: 'GET' }, (res) => {
        const h = res.headers['set-cookie']
        resolve(h ? (Array.isArray(h) ? h[0] : h) : null)
      })
      req.on('error', () => resolve(null))
      req.setTimeout(3000, () => { req.destroy(); resolve(null) })
      req.end()
    })
    if (sc) webAuthCookie = sc.split(';')[0]
  } catch { /* 服务未就绪 */ }
  return !!webAuthCookie
}

async function probeWeb() {
  // 任何 HTTP 响应（含 404 等启动期状态码）都证明服务进程活着
  try {
    const res = await fetch(WEB_URL, { signal: AbortSignal.timeout(3000) })
    return { up: true, detail: 'HTTP ' + res.status }
  } catch (e) {
    const detail = e && e.cause && e.cause.code ? e.cause.code : String((e && e.message) || e)
    return { up: false, detail: detail.slice(0, 80) }
  }
}

let givingUp = false
let lastGiveUpLogAt = 0
let quitting = false // 退出竞态防护：任何退出路径先置位，tick 立即静默

async function watchdogTick() {
  if (quitting) return
  // 1) 停止信号优先
  if (fs.existsSync(STOP_FILE)) {
    wlog('stop signal received, shutting down')
    quitting = true
    killOwnedBackend()
    fs.rmSync(STOP_FILE, { force: true })
    app.quit()
    return
  }
  // 2) 健康巡检
  const probe = await probeWeb()
  // 等待期间可能已进入退出流程（如烟测 quit/killOwnedBackend）：每个 await 之后都要复查，防止退出中又拉起新实例
  if (quitting) return
  if (probe.up) {
    if (failures > 0 || givingUp) {
      wlog('backend healthy again, resetting failure counter')
      failures = 0
      givingUp = false
    }
    return
  }
  // 3) 宕机判定以"子进程是否存活"为准：进程活着就是还在启动/运行，绝不误杀。
  //    dsh 冷启动时长随机器负载波动（实测 10-30 秒），用固定宽限期必然有撞车窗口。
  const childAlive = owned && dshChild && dshChild.pid && pidAlive(dshChild.pid)
  if (childAlive && Date.now() - lastSpawnAt < BOOT_TIMEOUT_MS) return
  if (childAlive) {
    wlog('boot timeout: child alive but not listening for 3min, force restarting')
  }
  // 4) 已放弃自动重启：继续监测，后台恢复后自动复位；否则每 60 秒提示一次
  if (givingUp) {
    if (Date.now() - lastGiveUpLogAt > 60000) {
      lastGiveUpLogAt = Date.now()
      wlog(`backend still down (${probe.detail}), auto-restart disabled (recover via 停止+启动脚本)`)
    }
    return
  }
  failures += 1
  if (failures > MAX_CONSECUTIVE_FAILURES) {
    wlog(`backend unreachable ${failures - 1} times in a row, giving up on auto-restart (will keep monitoring)`)
    givingUp = true
    lastGiveUpLogAt = Date.now()
    killOwnedBackend()
    return
  }
  wlog(`backend unreachable (${failures}/${MAX_CONSECUTIVE_FAILURES}, ${probe.detail}), restarting...`)
  // 运行期端口落进 Windows 保留段（EACCES）时重选端口，否则 spawn 必失败、会一路耗到放弃上限
  if (await probeBind(webPort) === 'reserved') {
    wlog(`web port ${webPort} is now reserved by Windows, reselecting`)
    await selectWebPort()
    failures = 0
    return
  }
  if (quitting) return
  // 重启前先探测端口：外部进程占用（如哑进程占端口但不响应 HTTP）时
  // 不反复 spawn（bind 必失败），改为等待外部实例退出后自动接管
  if (await portInUse(webPort)) {
    wlog(`port ${webPort} busy by external process, waiting without spawn`)
    failures = 0 // 不计入失败，避免触发放弃上限
    return
  }
  if (quitting) return
  killOwnedBackend()
  startDsh()
}

// ================= 壳窗口逻辑 =================
let win = null
let tray = null // 必须保持模块级引用，否则 Tray 会被 GC、图标消失

async function isWebUp() {
  try {
    await ensureWebAuthCookie()
    const headers = webAuthCookie ? { cookie: webAuthCookie } : undefined
    const res = await fetch(WEB_URL, { headers, redirect: 'manual', signal: AbortSignal.timeout(2000) })
    // 200：已鉴权可访问；303：鉴权成功重定向到 /（窗口侧加载带 token 即可）；其余（401）待 token 交换
    return res.status === 200 || res.status === 303
  } catch {
    return false
  }
}

const WebSocket = require('ws')
function isApiUp() {
  return new Promise((resolve) => {
    let settled = false
    const done = (v) => {
      if (settled) return
      settled = true
      try { ws.terminate() } catch { /* 已关闭 */ }
      resolve(v)
    }
    // 上游 0.1.2：WS 路径改为 /api/remote.mux，升级需会话 cookie（requestRejection = trusted host + isAuthenticated）
    const options = { headers: {} }
    if (webAuthCookie) options.headers.cookie = webAuthCookie
    const ws = new WebSocket(WEB_URL.replace('http://', 'ws://') + '/api/remote.mux', options)
    ws.on('open', () => done(true))
    ws.on('unexpected-response', (_req, res) => done(res.statusCode === 426))
    ws.on('error', () => done(false))
    setTimeout(() => done(false), 2500)
  })
}

async function waitFor(fn, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return true
    await new Promise(r => setTimeout(r, 500))
  }
  return false
}

// —— 自绘顶栏 + 功能按钮区（壳注入，不改动 DSH 前端本体）——
// 无边框窗口（frame:false）需要自绘标题栏：顶栏即可拖拽区域 + 四按钮
// （完全退出/最小化/最大化/关闭窗口，顺序自右向左），下方为预备功能按钮区。
// 通知通道：console.log 标记（console-message 事件必然送达）+ 自定义协议导航兜底（去重）。
const QUIT_PROTOCOL_URL = 'dsh-desktop://quit'
const CONSOLE_MARKERS = {
  QUIT: 'DSH_DESKTOP_QUIT',
  RESTART: 'DSH_DESKTOP_RESTART', // 彻底重启：重启前端与后台服务（relaunch 整个应用）
  MINIMIZE: 'DSH_DESKTOP_MINIMIZE',
  MAXIMIZE: 'DSH_DESKTOP_MAXIMIZE',
  CLOSE_WINDOW: 'DSH_DESKTOP_CLOSE_WINDOW',
  OPEN_SESSIONS: 'DSH_DESKTOP_OPEN_SESSIONS',
  BACKUP: 'DSH_DESKTOP_BACKUP',
  UPDATE: 'DSH_DESKTOP_UPDATE', // 备份更新：合并进既有备份
  MIGRATE: 'DSH_DESKTOP_MIGRATE', // 迁移：工作区换位置并搬文件
  RESTORE: 'DSH_DESKTOP_RESTORE',
  LAN_TOGGLE: 'DSH_DESKTOP_LAN_TOGGLE', // 局域网转发开关
}
const OVERLAY_INJECT = `(() => {
  if (document.getElementById('dsh-desktop-overlay')) return
  const style = document.createElement('style')
  style.textContent = '#dsh-desktop-overlay{position:fixed;top:0;left:0;right:0;z-index:2147483647;font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;user-select:none}'
  style.textContent += '#dsh-desktop-titlebar{display:flex;align-items:center;height:36px;background:rgba(17,24,39,.88);color:#e5e7eb;-webkit-app-region:drag;border-bottom:1px solid rgba(255,255,255,.08)}'
  style.textContent += '#dsh-desktop-title{flex:1;padding-left:12px;font-size:12px;letter-spacing:.5px;opacity:.85;white-space:nowrap;overflow:hidden}'
  style.textContent += '.dsh-dt-btn{width:38px;height:36px;border:none;background:transparent;color:#e5e7eb;font-size:14px;cursor:pointer;-webkit-app-region:no-drag;display:flex;align-items:center;justify-content:center;transition:background .15s}'
  style.textContent += '.dsh-dt-btn:hover{background:rgba(255,255,255,.12)}'
  style.textContent += '#dsh-desktop-quit:hover{background:rgba(220,38,38,.85)}'
  style.textContent += '#dsh-desktop-restart:hover{background:rgba(245,158,11,.75)}'
  style.textContent += '#dsh-desktop-toolbar{display:flex;align-items:center;gap:8px;padding:6px 12px;background:rgba(17,24,39,.72);border-bottom:1px solid rgba(255,255,255,.08)}'
  style.textContent += '.dsh-tool-btn{display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border:1px solid rgba(255,255,255,.22);border-radius:6px;background:rgba(255,255,255,.06);color:#e5e7eb;font-size:12px;cursor:pointer;transition:background .15s}'
  style.textContent += '.dsh-tool-btn:hover{background:rgba(255,255,255,.16)}'
  style.textContent += '#dsh-desktop-statusbar{position:fixed;bottom:0;left:0;right:0;height:28px;z-index:2147483646;display:flex;align-items:center;gap:16px;padding:0 12px;background:rgba(17,24,39,.88);color:#9ca3af;font-size:11px;border-top:1px solid rgba(255,255,255,.08);font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif}'
  style.textContent += '#dsh-desktop-statusbar b{color:#d1d5db;font-weight:600}'
  style.textContent += '#dsh-desktop-statusbar .st-dot{width:8px;height:8px;border-radius:50%;background:#22c55e;display:inline-block;margin-right:5px;vertical-align:1px}'
  style.textContent += '#dsh-desktop-statusbar .st-dot.off{background:#ef4444}'
  style.textContent += '#dsh-desktop-statusbar .st-spacer{flex:1}'
  // 弹层避让：dsh 前端弹层类名为 CSS-in-JS 生成（如 YngKKa_overlay），通用规则让其让出顶栏高度
  style.textContent += '[class*="_overlay"]{top:var(--dsh-overlay-h,83px)!important}'
  document.head.appendChild(style)
  const overlay = document.createElement('div')
  overlay.id = 'dsh-desktop-overlay'
  const bar = document.createElement('div')
  bar.id = 'dsh-desktop-titlebar'
  const title = document.createElement('div')
  title.id = 'dsh-desktop-title'
  title.textContent = 'DeepSeek Harness'
  const mkBtn = (id, titleText, glyph) => {
    const b = document.createElement('button')
    b.id = id
    b.className = 'dsh-dt-btn'
    b.title = titleText
    b.textContent = glyph
    b.onclick = () => console.log('DSH_DESKTOP_' + id.replace('dsh-desktop-', '').toUpperCase().replace(/-/g, '_'))
    return b
  }
  bar.appendChild(title)
  // 自右向左：完全退出 / 最小化 / 最大化-还原 / 关闭窗口（重启在最左，全局操作区聚合）
  bar.appendChild(mkBtn('dsh-desktop-restart', '彻底重启（重启前端与后台服务）', '\\u27F3'))
  bar.appendChild(mkBtn('dsh-desktop-quit', '完全退出（停止前端与后台）', '\\u23FB'))
  bar.appendChild(mkBtn('dsh-desktop-minimize', '最小化', '\\u2500'))
  bar.appendChild(mkBtn('dsh-desktop-maximize', '最大化 / 还原', '\\u2750'))
  bar.appendChild(mkBtn('dsh-desktop-close-window', '关闭窗口（回到托盘）', '\\u2715'))
  overlay.appendChild(bar)
  // 预备功能按钮区
  const toolbar = document.createElement('div')
  toolbar.id = 'dsh-desktop-toolbar'
  const mkTool = (id, titleText, html) => {
    const b = document.createElement('button')
    b.id = id
    b.className = 'dsh-tool-btn'
    b.title = titleText
    b.innerHTML = html
    b.onclick = () => console.log('DSH_DESKTOP_' + id.replace('dsh-desktop-', '').toUpperCase().replace(/-/g, '_'))
    return b
  }
  toolbar.appendChild(mkTool('dsh-desktop-open-sessions', '打开对话存档文件夹（dsh-home\\sessions）', '<span style="font-size:14px">\\uD83D\\uDCC1</span> 打开会话存档'))
  toolbar.appendChild(mkTool('dsh-desktop-backup', '将对话存档打包为 zip（可选保存位置）', '<span style="font-size:14px">\\uD83D\\uDCBE</span> 备份'))
  toolbar.appendChild(mkTool('dsh-desktop-migrate', '工作区迁移：选择新位置并把整个工作区（dsh-home）搬过去', '<span style="font-size:14px">\\uD83D\\uDCE4</span> 迁移'))
  toolbar.appendChild(mkTool('dsh-desktop-update', '备份更新：将当前对话存档合并进既有备份 zip', '<span style="font-size:14px">\\uD83D\\uDD04</span> 备份更新'))
  toolbar.appendChild(mkTool('dsh-desktop-restore', '从备份 zip 还原对话存档（当前会话自动留底可回退）', '<span style="font-size:14px">\\uD83D\\uDCE5</span> 恢复'))
  toolbar.appendChild(mkTool('dsh-desktop-lan-toggle', '局域网转发开关：局域网设备经确认后可访问本机（端口自动选定，开启后见提示与状态栏）', '<span style="font-size:14px">\\uD83C\\uDF10</span> 局域网'))
  overlay.appendChild(toolbar)
  document.body.appendChild(overlay)
  // 底部状态栏：后端在线状态（页面内轮询）/ 端口 / 工作区路径 / 版本
  // 全部用 textContent 赋值，避免 HTML/JS 字符串转义问题（路径含反斜杠）
  const statusbar = document.createElement('div')
  statusbar.id = 'dsh-desktop-statusbar'
  const mkSpan = (text) => { const s = document.createElement('span'); s.textContent = text; return s }
  const st = document.createElement('span')
  const dot = document.createElement('span'); dot.className = 'st-dot'
  const backendText = document.createElement('span'); backendText.className = 'st-backend'; backendText.textContent = '检测中…'
  st.appendChild(dot); st.appendChild(backendText)
  statusbar.appendChild(st)
  const portSpan = document.createElement('span')
  portSpan.append('端口 '); const portB = document.createElement('b'); portB.textContent = '__WEB_PORT__'; portSpan.appendChild(portB)
  statusbar.appendChild(portSpan)
  const homeSpan = document.createElement('span')
  homeSpan.append('工作区 '); const homeB = document.createElement('b'); homeB.className = 'st-home'; homeB.textContent = '…'; homeSpan.appendChild(homeB)
  statusbar.appendChild(homeSpan)
  const spacer = document.createElement('span'); spacer.className = 'st-spacer'
  statusbar.appendChild(spacer)
  const lanSpan = document.createElement('span')
  lanSpan.append('局域网 '); const lanB = document.createElement('b'); lanB.className = 'st-lan'; lanB.textContent = '关'; lanSpan.appendChild(lanB)
  statusbar.appendChild(lanSpan)
  const ipSpan = document.createElement('span')
  ipSpan.append('本机 '); const ipB = document.createElement('b'); ipB.className = 'st-ip'; ipB.textContent = '…'; ipSpan.appendChild(ipB)
  statusbar.appendChild(ipSpan)
  statusbar.appendChild(mkSpan('v__APP_VERSION__'))
  document.body.appendChild(statusbar)
  // 主进程推送局域网状态（toggle 后调用）；port 为实际监听端口（候选表中可能不是 3280）
  window.dshUpdateLan = (state, port) => {
    const el = document.querySelector('#dsh-desktop-statusbar .st-lan')
    if (!el) return
    el.textContent = state === 'on' ? ('开' + (port ? ' ' + port : '')) : '关'
    el.style.color = state === 'on' ? '#22c55e' : '#9ca3af'
  }
  const checkBackend = async () => {
    const ok = await fetch('http://127.0.0.1:__WEB_PORT__').then(() => true).catch(() => false)
    const dot = statusbar.querySelector('.st-dot')
    dot.className = 'st-dot' + (ok ? '' : ' off')
    statusbar.querySelector('.st-backend').textContent = ok ? '后端在线' : '后端离线'
  }
  checkBackend()
  setInterval(checkBackend, 5000)
  // 让出空间而非覆盖：给页面内容加等量 padding，两栏悬于顶部、状态栏贴底，均不遮挡内容
  const h = overlay.offsetHeight
  const sb = statusbar.offsetHeight
  overlay.style.setProperty('--dsh-overlay-h', h + 'px')
  document.body.style.paddingTop = h + 'px'
  document.body.style.paddingBottom = sb + 'px'
  document.body.style.boxSizing = 'border-box'
  document.body.dataset.dshOverlayH = String(h)
})()`

const APP_VERSION = '0.1.0' // 与 desktop/package.json 同步

// 本机局域网 IP（状态栏显示用）：取第一个非内部 IPv4，优先常见局域网段
function getLanIp() {
  const { networkInterfaces } = require('node:os')
  const addrs = []
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) addrs.push(a.address)
    }
  }
  if (!addrs.length) return ''
  // 优先 192.168.x / 10.x / 172.16-31.x，否则取第一个
  const prio = addrs.find((ip) => /^192\.168\./.test(ip) || /^10\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip))
  return prio || addrs[0]
}

function injectOverlay(w) {
  if (!w || w.isDestroyed()) return
  const url = w.webContents.getURL()
  if (!url.startsWith('http')) return // loading/错误页（data:）不注入
  const script = OVERLAY_INJECT
    .replaceAll('__WEB_PORT__', WEB_PORT)
    .replaceAll('__APP_VERSION__', APP_VERSION)
  w.webContents.executeJavaScript(script)
    .then(() => w.webContents.executeJavaScript(
      // JSON.stringify 生成合法 JS 字符串字面量（自动转义反斜杠），标准传值方式
      `document.querySelector('#dsh-desktop-statusbar .st-home')?.replaceChildren(document.createTextNode(${JSON.stringify(DSH_HOME_DIR)}));
       document.querySelector('#dsh-desktop-statusbar .st-ip')?.replaceChildren(document.createTextNode(${JSON.stringify(getLanIp() || '无')}));`,
    ))
    .catch(() => { /* 注入尽力而为 */ })
}

function requestQuitFromUi() {
  wlog('full quit requested from UI button')
  quitApp(true)
}

// 彻底重启：确认后 relaunch 整个应用（新进程重跑看门狗 → 后台服务随之重启），旧进程停止后台后退出
function requestRestartFromUi() {
  wlog('full restart requested from UI button')
  const restartNow = () => {
    // 传递 --dsh-restarted 标记：新进程可识别自己是重启后的实例（测试钩子用于验证闭环）
    app.relaunch({ args: process.argv.slice(1).concat(['--dsh-restarted']) })
    quitApp(true)
  }
  if (process.env.DSH_DESKTOP_AUTOCLICKRESTART === '1') {
    restartNow() // 测试钩子：跳过确认框
    return
  }
  const parent = win && !win.isDestroyed() ? win : undefined
  dialog.showMessageBox(parent, {
    type: 'question',
    title: '彻底重启',
    message: '确定要彻底重启 DeepSeek Harness 吗？',
    detail: '将停止并重启前端与后台服务（进行中的任务会中断）。',
    buttons: ['取消', '重启'],
    defaultId: 0,
    cancelId: 0,
  }).then((r) => {
    if (r.response === 1) restartNow()
  }).catch(() => { /* 忽略 */ })
}

// 打开对话存档文件夹（dsh-home\sessions，不存在则创建）
function openSessionsFolder() {
  const dir = path.join(DSH_HOME_DIR, 'sessions')
  try { fs.mkdirSync(dir, { recursive: true }) } catch { /* 忽略 */ }
  const { shell } = require('electron')
  shell.openPath(dir).then((err) => {
    if (err) wlog(`openSessionsFolder failed: ${err}`)
    else slog(`opened sessions folder: ${dir}`)
  })
}

// —— 工作区备份/迁移/恢复（图形化选路径 + 复用 backup-restore.ps1）——
const BACKUP_PS1 = path.join(ROOT_DIR, 'backup-restore.ps1')

function defaultBackupName() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `dsh-sessions-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.zip`
}

async function pickZipPath(action) {
  // 测试钩子：预设路径跳过对话框
  if (process.env.DSH_DESKTOP_TEST_ZIP) return { path: process.env.DSH_DESKTOP_TEST_ZIP, canceled: false }
  const parent = win && !win.isDestroyed() ? win : undefined
  if (action === 'backup') {
    const r = await dialog.showSaveDialog(parent, {
      title: '选择备份文件保存位置',
      defaultPath: path.join(app.getPath('documents'), defaultBackupName()),
      filters: [{ name: 'Zip 备份', extensions: ['zip'] }],
    })
    return { path: r.filePath || '', canceled: r.canceled }
  }
  const r = await dialog.showOpenDialog(parent, {
    title: action === 'restore' ? '选择要恢复的备份 zip' : '选择要更新的既有备份 zip',
    filters: [{ name: 'Zip 备份', extensions: ['zip'] }],
    properties: ['openFile'],
  })
  return { path: r.filePaths[0] || '', canceled: r.canceled }
}

function runBackupTool(action, zip) {
  // 异步执行（不阻塞主进程）：spawnSync 会阻塞事件循环，导致渲染进程 console 消息
  // 积压后批量乱序派发（曾引发重复执行与留底 rename 冲突）
  return new Promise((resolve) => {
    let out = ''
    try {
      const ps = spawn(
        path.join(SYS32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', BACKUP_PS1, '-Action', action, '-ZipPath', zip],
        { windowsHide: true },
      )
      ps.stdout.on('data', (d) => { out += d })
      ps.stderr.on('data', (d) => { out += d })
      ps.on('close', (code) => {
        const lines = out.trim().split(/\r?\n/)
        resolve({ ok: code === 0, out: lines[lines.length - 1] || '完成' })
      })
      ps.on('error', (e) => resolve({ ok: false, out: String(e && e.message || e) }))
    } catch (e) {
      resolve({ ok: false, out: String(e && e.message || e) })
    }
  })
}

let backupBusy = false // 全局互斥：任一备份操作进行中，其他操作直接忽略（防并发冲突）
async function handleBackupAction(action) {
  if (backupBusy) return
  if (!IS_WIN) {
    // 备份工具（PowerShell ps1）当前为 Windows 专属；POSIX 用系统 zip/tar 手动备份
    await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
      type: 'info', title: '备份工具',
      message: '备份/恢复工具当前支持 Windows',
      detail: 'Linux/macOS 请用系统 zip/tar 手动备份 dsh-home 目录。',
    })
    return
  }
  backupBusy = true
  try {
    const { path: zip, canceled } = await pickZipPath(action)
    if (canceled || !zip) return
    slog(`backup action ${action} → ${zip}`)
    const res = await runBackupTool(action, zip)
    wlog(`backup action ${action} ${res.ok ? 'OK' : 'FAIL'}: ${res.out}`)
    if (process.env.DSH_DESKTOP_TEST_ZIP) return // 测试模式不弹结果框
    await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
      type: res.ok ? 'info' : 'error',
      title: 'DeepSeek Harness',
      message: res.ok ? '操作完成' : '操作失败',
      detail: res.out,
    })
  } finally {
    backupBusy = false
  }
}

// —— 工作区迁移：选择新位置，把整个工作区（dsh-home）搬过去 ——
async function migrateWorkspace() {
  let target = process.env.DSH_DESKTOP_TEST_MIGRATE_TO || '' // 测试钩子：预设路径跳过对话框
  slog(`migrateWorkspace: test_target=[${target}]`)
  if (!target) {
    const r = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, {
      title: '选择工作区迁移目标目录（需为空目录）',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (r.canceled) return
    target = r.filePaths[0] || ''
  }
  if (!target) return
  // 校验目标为空目录
  try {
    const entries = fs.readdirSync(target)
    if (entries.length > 0) {
      if (!process.env.DSH_DESKTOP_TEST_MIGRATE_TO) {
        await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
          type: 'error', title: '迁移失败', message: '目标目录非空', detail: '请选择空目录作为迁移目标。',
        })
      }
      return
    }
  } catch {
    return
  }
  // 停后台（避免会话写入中的不一致），再搬移
  wlog(`migrate: stopping backend before move`)
  killOwnedBackend()
  try {
    fs.cpSync(DSH_HOME_DIR, target, { recursive: true })
    fs.rmSync(DSH_HOME_DIR, { recursive: true, force: true })
  } catch (e) {
    wlog(`migrate failed: ${e && e.message || e}`)
    if (!process.env.DSH_DESKTOP_TEST_MIGRATE_TO) {
      await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
        type: 'error', title: '迁移失败', message: '搬移工作区失败', detail: String(e && e.message || e),
      })
    }
    return
  }
  // 记录新位置（下次启动生效）
  try {
    fs.writeFileSync(HOME_LOC_FILE, JSON.stringify({ home: target }, null, 2))
  } catch (e) {
    wlog(`migrate: failed to write home-location.json: ${e && e.message || e}`)
  }
  DSH_HOME_DIR = target
  wlog(`workspace migrated to ${target}`)
  slog(`workspace migrated to ${target}`)
  if (!process.env.DSH_DESKTOP_TEST_MIGRATE_TO) {
    await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
      type: 'info', title: '迁移完成',
      message: '工作区已迁移',
      detail: `新位置：${target}\n后台已停止，请重启应用使新位置生效。`,
    })
  }
}

// —— 局域网转发 + 确认鉴权（不修改 harness；0.0.0.0:<选定端口> → 127.0.0.1:<选定的 DSH 端口>）——
// 设计：默认关闭；开启后局域网设备访问转发端口先见"申请页"→ 电脑端弹确认 → 授权
// 后下发持久 Cookie（lan-auth.json 记录），局域网状态不变则确权不失效。可一键撤销。
// 端口：与 DSH 端口同理，Windows 动态保留段会漂移（2026-11-06 实测 3252-3351 覆盖了原固定端口 3280，
// 导致 listen EACCES、局域网功能整体失效）。故按候选表实测绑定，实际端口在开启时提示并显示于状态栏。
const LAN_PORT_CANDIDATES = [3280, 4280, 5280, 6280, 7280, 8280, 10280]
let lanPort = LAN_PORT_CANDIDATES[0]
const LAN_COOKIE = 'dsh_lan_auth'
const LAN_AUTH_FILE = path.join(DIR, 'lan-auth.json')
let lanServer = null

const LAN_APPLY_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>DeepSeek Harness 局域网访问</title>
<style>body{font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#111827;color:#e5e7eb}
.box{text-align:center;max-width:420px}.btn{display:inline-block;margin-top:20px;padding:14px 32px;font-size:16px;border:none;border-radius:8px;background:#2563eb;color:#fff;cursor:pointer}
.msg{margin-top:14px;font-size:13px;color:#9ca3af}</style></head>
<body><div class="box"><h2>DeepSeek Harness</h2>
<p style="font-size:14px;color:#d1d5db">这是一台局域网内的 DeepSeek Harness。</p>
<p style="font-size:13px;color:#9ca3af">首次访问需要电脑端确认授权。</p>
<button class="btn" id="apply">申请访问</button>
<div class="msg" id="msg"></div></div>
<script>document.getElementById('apply').onclick = async () => {
  const m = document.getElementById('msg')
  m.textContent = '已发送申请，请等待电脑端确认……'
  const r = await fetch('/__lan_apply', { method: 'POST' })
  if (r.ok) location.href = '/' + location.search
  else m.textContent = '申请被拒绝'
}</script></body></html>`

function loadLanAuth() {
  try { return JSON.parse(fs.readFileSync(LAN_AUTH_FILE, 'utf8')) } catch { return { devices: [] } }
}
function saveLanAuth(a) {
  try { fs.writeFileSync(LAN_AUTH_FILE, JSON.stringify(a, null, 2)) } catch (e) { wlog(`lan-auth save failed: ${e && e.message || e}`) }
}
function lanTokenFrom(req) {
  const c = req.headers.cookie || ''
  const m = c.match(new RegExp(LAN_COOKIE + '=([^;]+)'))
  return m ? m[1] : null
}
function lanAuthorized(req) {
  const t = lanTokenFrom(req)
  if (!t) return false
  return loadLanAuth().devices.some((d) => d.token === t)
}

function proxyHttp(req, res) {
  const headers = { ...req.headers, host: `127.0.0.1:${webPort}` }
  // 上游 0.1.2：/ 与 /api 需要 dsh 会话 cookie；LAN 授权 cookie 不传给 dsh
  delete headers.cookie
  if (webAuthCookie) headers.cookie = webAuthCookie
  // 局域网客户端可能随时断开（手机锁屏/切网）；两侧 socket 都要吞掉 EPIPE/ECONNRESET，
  // 否则会冒泡成 uncaughtException（2026-12-07 实测）
  req.on('error', () => { try { p.destroy() } catch { /* ignore */ } })
  res.on('error', () => { try { p.destroy() } catch { /* ignore */ } })
  const p = http.request({ host: '127.0.0.1', port: webPort, path: req.url, method: req.method, headers }, (pres) => {
    res.writeHead(pres.statusCode, pres.headers)
    pres.on('error', () => { try { res.destroy() } catch { /* ignore */ } })
    pres.pipe(res)
  })
  p.on('error', () => { try { res.writeHead(502); res.end('Bad Gateway') } catch { /* ignore */ } })
  req.pipe(p)
}

function proxyUpgrade(req, socket, head) {
  const headers = { ...req.headers, host: `127.0.0.1:${webPort}` }
  delete headers.cookie
  if (webAuthCookie) headers.cookie = webAuthCookie
  socket.on('error', () => { /* 客户端异常断开：吞掉，避免 uncaughtException */ })
  const p = http.request({
    host: '127.0.0.1', port: webPort, path: req.url,
    headers,
  })
  p.on('upgrade', (pres, psocket, phead) => {
    const lines = ['HTTP/1.1 101 Switching Protocols']
    for (const [k, v] of Object.entries(pres.headers)) {
      if (k.toLowerCase() === 'connection' || k.toLowerCase() === 'upgrade') continue
      lines.push(`${k}: ${v}`)
    }
    lines.push('Connection: Upgrade', 'Upgrade: websocket', '')
    socket.write(lines.join('\r\n') + '\r\n') // 头结束需完整空行 \r\n\r\n（ws 库严格解析）
    if (phead && phead.length) psocket.unshift(phead)
    // 任一侧异常断开时销毁另一侧；事件必须各自吞掉（2026-12-07 实测 ECONNRESET 冒泡）
    socket.on('error', () => { try { psocket.destroy() } catch { /* ignore */ } })
    psocket.on('error', () => { try { socket.destroy() } catch { /* ignore */ } })
    psocket.pipe(socket); socket.pipe(psocket)
  })
  p.on('error', () => { try { socket.destroy() } catch { /* ignore */ } })
  if (head && head.length) p.write(head) // 客户端 upgrade 首包必须转发给后端
  p.end()
}

async function lanHandleApply(req, res) {
  const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '')
  let approved = false
  if (process.env.DSH_DESKTOP_LAN_AUTOAPPROVE === '1') {
    approved = true // 测试钩子：跳过确认框
  } else {
    const { response } = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
      type: 'question',
      buttons: ['允许', '拒绝'],
      defaultId: 1, cancelId: 1,
      title: '局域网访问申请',
      message: `设备 ${ip} 申请访问 DeepSeek Harness`,
      detail: '允许后该设备可浏览并操作本机 agent（工作区写入权限）。',
    })
    approved = response === 0
    if (approved) slog(`lan: approved ${ip}`)
  }
  if (!approved) { try { res.writeHead(403); res.end('denied') } catch { /* ignore */ } return }
  const token = crypto.randomBytes(16).toString('hex')
  const auth = loadLanAuth()
  auth.devices = auth.devices.filter((d) => d.ip !== ip) // 同一设备重新授权则替换
  auth.devices.push({ token, ip, at: new Date().toISOString() })
  saveLanAuth(auth)
  try {
    res.writeHead(200, {
      'Set-Cookie': `${LAN_COOKIE}=${token}; Path=/; Max-Age=31536000; HttpOnly`, // HttpOnly：防页面 JS 窃取授权 token
      'Content-Type': 'text/html; charset=utf-8',
    })
    res.end('<script>location.href="/"</script>')
  } catch { /* ignore */ }
}

// 新建一个带完整请求/升级处理的转发服务器（每次尝试端口都用全新实例，避免半开状态残留）
function createLanServer() {
  const srv = http.createServer((req, res) => {
    if (lanAuthorized(req)) { proxyHttp(req, res); return }
    if (req.url === '/__lan_apply' && req.method === 'POST') { lanHandleApply(req, res); return }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(LAN_APPLY_PAGE)
  })
  srv.on('upgrade', (req, socket, head) => {
    if (lanAuthorized(req)) proxyUpgrade(req, socket, head)
    else { try { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy() } catch { /* ignore */ } }
  })
  // 畸形请求/客户端中途断开：直接销毁，不让 clientError 变成进程级异常
  srv.on('clientError', (_err, socket) => { try { socket.destroy() } catch { /* ignore */ } })
  return srv
}

// 在指定端口上真正 listen（不先探测），失败返回 false —— 避免"探测可用但 listen 失败"的竞态
function listenLanServer(srv, port) {
  return new Promise((resolve) => {
    const onError = (e) => { srv.removeListener('listening', onListening); wlog(`LAN port ${port} unavailable: ${e && e.code || e}`); resolve(false) }
    const onListening = () => { srv.removeListener('error', onError); resolve(true) }
    srv.once('error', onError)
    srv.once('listening', onListening)
    srv.listen(port, '0.0.0.0')
  })
}

// 依次尝试候选端口，成功即返回实际端口；全失败返回 null
async function startLanProxy() {
  if (lanServer) return lanPort
  for (const port of LAN_PORT_CANDIDATES) {
    const srv = createLanServer()
    if (await listenLanServer(srv, port)) {
      lanServer = srv
      lanPort = port
      srv.on('error', (e) => wlog(`LAN proxy error: ${e && e.message || e}`))
      wlog(`LAN proxy listening on 0.0.0.0:${port} (→ ${WEB_URL})`)
      pushLanStatus(true)
      return port
    }
  }
  wlog('LAN proxy failed: no bindable candidate port')
  return null
}

function pushLanStatus(on) {
  if (!win || win.isDestroyed()) return
  win.webContents.executeJavaScript(
    `window.dshUpdateLan && window.dshUpdateLan(${on ? "'on'" : "'off'"}, ${on ? lanPort : 'null'})`,
  ).catch(() => { /* 页面未就绪时忽略 */ })
}

async function toggleLanProxy() {
  if (lanServer) {
    try { lanServer.close() } catch { /* ignore */ }
    lanServer = null
    wlog('LAN proxy stopped')
    pushLanStatus(false)
    return
  }
  const port = await startLanProxy()
  const parent = win && !win.isDestroyed() ? win : undefined
  if (port === null) {
    // 全部候选端口不可用（被保留段圈住 / 被占用）——明确报错，避免"点了没反应"
    dialog.showMessageBox(parent, {
      type: 'error',
      title: '局域网转发开启失败',
      message: '没有可用端口',
      detail: `已尝试 ${LAN_PORT_CANDIDATES.join(' / ')}，均被系统保留段或其它程序占用。\n可运行 netsh interface ipv4 show excludedportrange protocol=tcp 查看保留段。`,
    }).catch(() => { /* ignore */ })
    return
  }
  // 防火墙提示（开启时提醒；管理员权限下 netsh 可自动放行，此处仅提示）
  // 测试钩子 LAN_AUTOAPPROVE=1 下跳过：无头测试没人点掉模态框，会阻塞后续退出
  if (process.env.DSH_DESKTOP_LAN_AUTOAPPROVE !== '1') {
    dialog.showMessageBox(parent, {
      type: 'info',
      title: '局域网转发已开启',
      message: `已监听 0.0.0.0:${port}（转发到本机 dsh）`,
      detail: `手机/其他设备访问 http://<本机局域网IP>:${port} 会先看到申请页，电脑端确认后即可使用。\n如设备无法连接，请在防火墙放行 TCP ${port} 入站。`,
    }).catch(() => { /* ignore */ })
  }
}

function dispatchUiMessage(marker) {
  slog(`dispatch marker received: ${marker}`)
  switch (marker) {
    case CONSOLE_MARKERS.QUIT:
      requestQuitFromUi()
      break
    case CONSOLE_MARKERS.RESTART:
      requestRestartFromUi()
      break
    case CONSOLE_MARKERS.MINIMIZE:
      if (win && !win.isDestroyed()) win.minimize()
      break
    case CONSOLE_MARKERS.MAXIMIZE:
      if (win && !win.isDestroyed()) {
        if (win.isMaximized()) win.unmaximize()
        else win.maximize()
      }
      break
    case CONSOLE_MARKERS.CLOSE_WINDOW:
      if (win && !win.isDestroyed()) win.close() // 关窗回托盘
      break
    case CONSOLE_MARKERS.OPEN_SESSIONS:
      openSessionsFolder()
      break
    case CONSOLE_MARKERS.BACKUP:
      handleBackupAction('backup')
      break
    case CONSOLE_MARKERS.UPDATE:
      handleBackupAction('update')
      break
    case CONSOLE_MARKERS.MIGRATE:
      migrateWorkspace()
      break
    case CONSOLE_MARKERS.RESTORE:
      handleBackupAction('restore')
      break
    case CONSOLE_MARKERS.LAN_TOGGLE:
      toggleLanProxy().catch((e) => wlog(`LAN toggle error: ${e && e.message || e}`))
      break
  }
}

async function pageBootFailed(w) {
  try {
    const text = await w.webContents.executeJavaScript(
      'document.body ? document.body.innerText : ""',
    )
    return text.includes('Failed to load plugins')
  } catch {
    return false
  }
}

const LOADING_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>DeepSeek Harness</title>
<style>body{font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#111827;color:#e5e7eb}
.box{text-align:center}.spin{width:32px;height:32px;border:3px solid #374151;border-top-color:#2563eb;border-radius:50%;animation:s 1s linear infinite;margin:0 auto 16px}
@keyframes s{to{transform:rotate(360deg)}}</style></head>
<body><div class="box"><div class="spin"></div><div>正在启动 DeepSeek Harness 后台……</div>
<div style="font-size:12px;color:#9ca3af;margin-top:8px">首次或升级后冷启动约需 10-120 秒，请稍候</div></div></body></html>`

const ERROR_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>DeepSeek Harness</title>
<style>body{font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#111827;color:#e5e7eb}
.box{max-width:420px;text-align:center;line-height:1.7}
code{background:#1f2937;padding:2px 6px;border-radius:4px;font-size:12px}</style></head>
<body><div class="box"><h2>后台服务启动失败</h2>
<p>3 分钟内未就绪。请查看 <code>desktop\\watchdog.log</code> 与 <code>desktop\\dsh-web.log</code>。</p>
<p>可双击 <code>stopexit.cmd</code> 清理后，再双击 <code>startrun.cmd</code> 重试。</p></div></body></html>`

async function bootWindowInto(w) {
  // 升级后首次冷启动需 tsx 现场编译，可能超过 2 分钟（2026-12-07 实测约 120s），
  // 因此与看门狗 BOOT_TIMEOUT_MS 对齐，避免后端稍后已就绪但窗口已显示失败页。
  const up = await waitFor(isWebUp, BOOT_TIMEOUT_MS)
  slog(`bootWindow: waitWebUp=${up}`)
  if (!up) {
    slog('bootWindow: TIMEOUT — 180s 内后台未就绪')
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(ERROR_HTML))
    return false
  }
  const apiOk = await waitFor(isApiUp, 30000)
  slog(`bootWindow: waitApiUp=${apiOk}`)
  if (!apiOk) {
    slog('bootWindow: TIMEOUT — /api 路由 30s 内未就绪')
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(ERROR_HTML))
    return false
  }
  slog('bootWindow: loading URL')
  // 上游 0.1.2：首次加载需带启动 token（/ 带 token → 303 + Set-Cookie，浏览器自动种 cookie 后正常进入）
  await w.loadURL(webUrlWithToken())
  slog('bootWindow: loaded')
  // 宿主刚启动时 /api 路由与前端插件树可能尚未完全就绪：失败则等待并重载（最多 7 次）
  for (let attempt = 0; attempt < 7; attempt++) {
    await new Promise(r => setTimeout(r, 5000))
    if (!(await pageBootFailed(w))) break
    slog(`bootWindow: frontend boot failed, waiting for api then reloading (${attempt + 1}/7)`)
    await waitFor(isApiUp, 10000)
    await w.loadURL(webUrlWithToken())
  }
  return true
}

async function openShellWindow() {
  if (win && !win.isDestroyed()) {
    win.show()
    win.focus()
    return
  }
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    title: 'DeepSeek Harness',
    frame: false, // 无边框：自绘顶栏（拖拽 + 彻底重启/完全退出/最小化/最大化/关闭窗口）
    icon: APP_ICON,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('console-message', (_e, level, message) => {
    if (typeof message === 'string') {
      const marker = message.trim()
      if (Object.values(CONSOLE_MARKERS).includes(marker)) {
        dispatchUiMessage(marker)
        return
      }
    }
    slog(`console[${level}]: ${message}`)
  })
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    slog(`did-fail-load: ${code} ${desc} ${url}`)
  })
  // 自绘顶栏 + 功能按钮区：每次页面加载完成后注入（重载循环后同样生效）
  win.webContents.on('did-finish-load', () => injectOverlay(win))
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith(QUIT_PROTOCOL_URL)) {
      e.preventDefault()
      requestQuitFromUi()
    }
  })
  win.on('closed', () => { win = null })
  // 立即显示 loading 页（即时反馈），后台就绪后切入真实 UI
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(LOADING_HTML))
  const ok = await bootWindowInto(win)
  if (!ok) {
    if (SMOKE) {
      // 烟测兜底：启动失败也要留下诊断并退出，避免测试永久挂起
      try {
        const img = await win.webContents.capturePage()
        fs.writeFileSync(path.join(DIR, 'smoke.png'), img.toPNG())
      } catch { /* 截图尽力而为 */ }
      try {
        fs.writeFileSync(path.join(DIR, 'smoke.txt'), JSON.stringify({
          bootFailed: true,
          title: '后台服务启动失败',
          url: win.webContents.getURL(),
        }))
      } catch { /* 诊断尽力而为 */ }
      slog('smoke: backend boot failed, diagnostics saved, quitting')
      quitting = true
      killOwnedBackend()
      app.quit()
    }
    return
  }

  if (process.env.DSH_DESKTOP_CLOSEWIN === '1') {
    slog('closewin (test hook): closing window, staying in tray')
    win.close()
    return
  }
  if (process.env.DSH_DESKTOP_AUTOCLICKQUIT === '1') {
    await new Promise(r => setTimeout(r, 3000))
    slog('autoclickquit (test hook): clicking injected quit button')
    await win.webContents.executeJavaScript(`document.getElementById('dsh-desktop-quit')?.click()`)
    return
  }
  if (process.env.DSH_DESKTOP_AUTOCLICKRESTART === '1') {
    if (process.argv.includes('--dsh-restarted')) {
      // 重启后的实例：等新看门狗把后台拉起，验证闭环后停后台退出
      const up = await waitFor(isWebUp, BOOT_TIMEOUT_MS)
      slog(`autoclickrestart (test hook): restarted instance confirmed, webUp=${up}, pid=${process.pid}`)
      quitting = true
      killOwnedBackend()
      app.quit()
      return
    }
    await new Promise(r => setTimeout(r, 3000))
    slog('autoclickrestart (test hook): clicking injected restart button')
    await win.webContents.executeJavaScript(`document.getElementById('dsh-desktop-restart')?.click()`)
    return // relaunch 已安排，本进程即将退出
  }
  if (process.env.DSH_DESKTOP_AUTOCLICKOPEN === '1') {
    await new Promise(r => setTimeout(r, 3000))
    slog('autoclickopen (test hook): clicking open-sessions button')
    await win.webContents.executeJavaScript(`document.getElementById('dsh-desktop-open-sessions')?.click()`)
    await new Promise(r => setTimeout(r, 3000))
    slog('autoclickopen done, quitting')
    quitting = true
    app.quit()
  }
  if (process.env.DSH_DESKTOP_AUTOBACKUPTEST === '1') {
    // 串行点击 备份→备份更新→恢复（配合 DSH_DESKTOP_TEST_ZIP 跳过对话框）
    await new Promise(r => setTimeout(r, 3000))
    for (const id of ['dsh-desktop-backup', 'dsh-desktop-update', 'dsh-desktop-restore']) {
      slog(`autobackuptest: clicking ${id}`)
      await win.webContents.executeJavaScript(`document.getElementById('${id}')?.click()`)
      await new Promise(r => setTimeout(r, 12000)) // 等待压缩/解压完成（console 消息可能延迟派发）
    }
    slog('autobackuptest done, quitting')
    quitting = true
    app.quit()
  }
  if (process.env.DSH_DESKTOP_PROBESETTINGS === '1') {
    // 诊断钩子：点击"设置"并收集弹层 DOM 类名（用于修复弹层被顶栏遮挡）
    await new Promise(r => setTimeout(r, 3000))
    slog('probesettings: clicking settings')
    await win.webContents.executeJavaScript(`(() => {
      const els = [...document.querySelectorAll('*')].filter(e => e.textContent && e.textContent.trim() === '设置' && e.children.length === 0)
      if (els[0]) els[0].click()
      return els.length
    })()`)
    await new Promise(r => setTimeout(r, 2500))
    const probes = await win.webContents.executeJavaScript(`(() => {
      const out = []
      for (const el of document.querySelectorAll('body *')) {
        const s = getComputedStyle(el)
        if (s.position === 'fixed' && el.offsetWidth > 100 && el.offsetHeight > 50) {
          out.push((el.className || el.id || el.tagName).toString().slice(0, 80))
        }
      }
      return JSON.stringify(out.slice(0, 12))
    })()`)
    slog(`probesettings: fixed layers = ${probes}`)
    quitting = true
    app.quit()
  }
  if (process.env.DSH_DESKTOP_AUTOCLICKLAN === '1') {
    // 局域网转发测试钩子：点击 LAN 开关开启转发，保持 45 秒供外部脚本测试后退出
    await new Promise(r => setTimeout(r, 3000))
    slog('autoclicklan: clicking LAN toggle')
    await win.webContents.executeJavaScript(`document.getElementById('dsh-desktop-lan-toggle')?.click()`)
    await new Promise(r => setTimeout(r, 10000))
    // 校验状态栏是否反映实际端口（端口可能因 Windows 保留段而落在候选表中段）
    try {
      const shown = await win.webContents.executeJavaScript(
        `document.querySelector('#dsh-desktop-statusbar .st-lan')?.textContent || '(missing)'`,
      )
      slog(`autoclicklan: statusbar LAN = ${shown}`)
    } catch { /* 尽力而为 */ }
    await new Promise(r => setTimeout(r, 35000))
    slog('autoclicklan done, quitting')
    quitting = true
    killOwnedBackend() // 测试钩子直接 app.quit 不会走托盘退出的停后台路径，须显式停止
    app.quit()
  }
  if (process.env.DSH_DESKTOP_AUTOMIGRATETEST === '1') {
    // 点击迁移按钮（配合 DSH_DESKTOP_TEST_MIGRATE_TO 预设目标目录跳过对话框）
    await new Promise(r => setTimeout(r, 3000))
    slog('automigratetest: clicking migrate button')
    await win.webContents.executeJavaScript(`document.getElementById('dsh-desktop-migrate')?.click()`)
    await new Promise(r => setTimeout(r, 6000))
    slog('automigratetest done, quitting')
    quitting = true
    app.quit()
  }
  if (SMOKE) {
    // 等待状态栏后端探测落定再取样（高负载/升级后首启时页面异步数据可能较慢；最多等 25 秒）
    for (let i = 0; i < 25; i++) {
      const settled = await win.webContents.executeJavaScript(
        `document.querySelector('#dsh-desktop-statusbar .st-backend')?.textContent !== '检测中…'`,
      ).catch(() => false)
      if (settled) break
      await new Promise(r => setTimeout(r, 1000))
    }
    await new Promise(r => setTimeout(r, 1000))
    const img = await win.webContents.capturePage()
    fs.writeFileSync(path.join(DIR, 'smoke.png'), img.toPNG())
    const diag = await win.webContents.executeJavaScript(`(async () => {
      const out = { title: document.title, url: location.href, ua: navigator.userAgent.slice(0, 80) }
      out.overlay = !!document.getElementById('dsh-desktop-overlay')
      out.titlebarBtns = ['restart', 'quit', 'minimize', 'maximize', 'close-window']
        .map((n) => 'dsh-desktop-' + n)
        .filter((id) => !!document.getElementById(id)).length
      out.titlebarOrder = [...(document.getElementById('dsh-desktop-titlebar')?.children || [])]
        .filter((el) => el.classList.contains('dsh-dt-btn'))
        .map((el) => el.id.replace('dsh-desktop-', ''))
        .join(',')
      out.openSessionsBtn = !!document.getElementById('dsh-desktop-open-sessions')
      out.backupBtns = ['backup', 'migrate', 'update', 'restore']
        .map((n) => 'dsh-desktop-' + n)
        .filter((id) => !!document.getElementById(id)).length
      out.statusbar = !!document.getElementById('dsh-desktop-statusbar')
      out.homeFromMain = ${JSON.stringify(DSH_HOME_DIR)}
      out.homeFromDom = document.querySelector('#dsh-desktop-statusbar .st-home')?.textContent || ''
      out.statusText = document.getElementById('dsh-desktop-statusbar')?.textContent.slice(0, 120) || ''
      out.bodyPaddingBottom = document.body.style.paddingBottom
      out.overlayHeight = document.body.dataset.dshOverlayH || '0'
      out.bodyPaddingTop = document.body.style.paddingTop
      out.geometry = (() => {
        const ov = document.getElementById('dsh-desktop-overlay')
        if (!ov) return 'NO_OVERLAY'
        const ovBottom = ov.getBoundingClientRect().bottom
        // 注意：此处位于外层模板字符串内，只能拼接字符串（反引号或美元花括号会终止外层模板）
        const describe = (el) => {
          const r = el.getBoundingClientRect()
          return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + '.'
            + String(el.className || '').slice(0, 40)
            + ' top=' + Math.round(r.top) + ' pos=' + getComputedStyle(el).position
        }
        const all = [...document.querySelectorAll('body *')].filter((el) => {
          if (el.closest('#dsh-desktop-overlay')) return false
          const r = el.getBoundingClientRect()
          return r.height > 4 && r.width > 4
        }).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
        // 文档流元素（排除 fixed/absolute 装饰层）才是"被遮挡的内容"判据；
        // 同时保留原始全量列表，避免指标收窄掩盖真实遮挡
        const flow = all.filter((el) => {
          const pos = getComputedStyle(el).position
          return pos !== 'fixed' && pos !== 'absolute'
        })
        out.topElementsRaw = all.slice(0, 5).map(describe)
        out.topElementsFlow = flow.slice(0, 5).map(describe)
        const t = flow[0] ? flow[0].getBoundingClientRect().top : -1
        return JSON.stringify({ overlayBottom: Math.round(ovBottom), topContentTop: Math.round(t), overlap: t < ovBottom })
      })()
      out.bodyText = document.body ? document.body.innerText.slice(0, 300) : '(no body)'
      try {
        const r = await fetch('/api/remote.mux', { headers: { Upgrade: 'websocket' } })
        out.fetchMux = 'status ' + r.status
      } catch (e) { out.fetchMux = 'ERROR: ' + String(e).slice(0, 120) }
      try {
        out.ws = await new Promise((resolve) => {
          let settled = false
          const done = (x) => { if (!settled) { settled = true; resolve(x) } }
          const ws = new WebSocket('ws://127.0.0.1:${WEB_PORT}/api/remote.mux')
          ws.onopen = () => done('OPEN')
          ws.onerror = (e) => done('ERROR')
          ws.onclose = (e) => done('CLOSE ' + e.code)
          setTimeout(() => done('TIMEOUT'), 5000)
        })
      } catch (e) { out.ws = 'THREW: ' + String(e).slice(0, 120) }
      return JSON.stringify(out)
    })()`)
    fs.writeFileSync(path.join(DIR, 'smoke.txt'), diag)
    slog('smoke diagnostics saved, stopping backend and quitting')
    quitting = true
    killOwnedBackend()
    app.quit()
    return
  }
  if (AUTOQUIT) {
    slog('autoquit (test hook), quitting without stopping backend')
    quitting = true
    app.quit()
  }
}

function quitApp(stopBackend) {
  quitting = true
  if (stopBackend) {
    wlog('tray menu quit: stopping backend')
    killOwnedBackend()
  }
  app.quit()
}

// ================= 主流程 =================
async function main() {
  // 未打包应用设置 AUMID（仅 Windows）：任务栏图标正确跟随窗口 icon，分组与任务栏行为更稳定
  if (IS_WIN) app.setAppUserModelId('com.svpts.deepseek-harness-local')
  fs.writeFileSync(PID_FILE, String(process.pid))
  fs.rmSync(STOP_FILE, { force: true }) // 清掉可能残留的停止标记
  // 先选定可用 Web 端口（跳过 Windows 保留段/非 HTTP 占用），再启看门狗与开窗——
  // 否则端口落进保留段时 dsh 每次都 EACCES 启动失败，一路耗到"放弃自动重启"
  await selectWebPort()
  wlog(`tray app started (pid ${process.pid})${SMOKE ? ' (smoke)' : ''}${AUTOQUIT ? ' (autoquit)' : ''} (web port ${webPort})`)

  tray = new Tray(TRAY_ICON)
  tray.setToolTip('DeepSeek Harness')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 DeepSeek Harness', click: () => openShellWindow() },
    { type: 'separator' },
    { label: '退出（停止后台服务）', click: () => quitApp(true) },
  ]))
  tray.on('click', () => openShellWindow())

  setInterval(() => {
    watchdogTick().catch((e) => wlog(`tick error: ${e && e.stack ? e.stack : e}`))
  }, HEALTH_INTERVAL_MS)
  watchdogTick()

  openShellWindow() // 启动即开窗（首次冷启动约 10-30 秒出真实 UI，期间显示 loading 页）
}

process.on('uncaughtException', (err) => {
  wlog(`uncaughtException: ${err && err.stack ? err.stack : err}`)
})
process.on('unhandledRejection', (err) => {
  wlog(`unhandledRejection: ${err && err.stack ? err.stack : err}`)
})
process.on('exit', () => {
  try { fs.rmSync(PID_FILE, { force: true }) } catch { /* ignore */ }
})
// 关键：必须订阅 window-all-closed，否则 Electron 默认行为是关窗即退出应用（托盘会消失）。
// 关窗只回到托盘，后台继续运行；显式退出仅经托盘菜单/停止信号/测试钩子。
app.on('window-all-closed', () => { /* 保持托盘驻留，不退出 */ })

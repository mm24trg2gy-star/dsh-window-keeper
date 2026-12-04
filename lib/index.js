/**
 * dsh-window-keeper — Host 半部（薄外壳）
 *
 * 它自己不搬窗口。窗口逻辑全在 assets/window-keeper.ps1 里，
 * 这个外壳只做三件事：把脚本装到 %LOCALAPPDATA%\dsh-window-keeper、
 * 管开机自启、给设置页提供开关/状态/手动操作。
 *
 * 所以客户端升级、插件系统换代时，窗口记忆本身不受影响。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const name = 'dsh-window-keeper'
const inject = ['webServer']

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')).version || '0.0.0' }
  catch { return '0.0.0' }
})()

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
const ROAMING = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
const SYSTEM32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')
const POWERSHELL = path.join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const EXPLORER = path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe')
const DATA_DIR = process.env.DSH_WINDOW_KEEPER_DIR || path.join(LOCAL, 'dsh-window-keeper')
const SCRIPT = path.join(DATA_DIR, 'window-keeper.ps1')
const LAUNCH_VBS = path.join(DATA_DIR, 'launch-hidden.vbs')
const CONFIG_FILE = path.join(DATA_DIR, 'config.json')
const STATE_FILE = path.join(DATA_DIR, 'window-state.json')
const LOG_FILE = path.join(DATA_DIR, 'keeper.log')
const PID_FILE = path.join(DATA_DIR, 'keeper.pid')
const STARTUP_LNK = path.join(ROAMING, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'dsh-window-keeper.lnk')

const DEFAULTS = { enabled: true, autostart: true, watchdogSeconds: 60, watchdogOnce: false }
const ROUTE = '/window-keeper'

let watchdogTimer = null
let watchdogActive = false

function log(msg) {
  try { fs.appendFileSync(LOG_FILE, new Date().toISOString() + ' shell: ' + msg + '\n') } catch {}
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) } catch { return null }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  // 原子写：截断的 config.json 会被当成默认值（enabled:true）而“自己打开开关”
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, file)
}

function readConfig() {
  return Object.assign({}, DEFAULTS, readJson(CONFIG_FILE) || {})
}

function writeConfig(patch) {
  const next = Object.assign({}, readConfig(), patch || {})
  writeJson(CONFIG_FILE, next)
  return next
}

/** pid 文件现在写 JSON（pid + startedAt + script）；兼容旧版的纯数字。 */
function readPidRecord() {
  try {
    const raw = fs.readFileSync(PID_FILE, 'utf8').trim()
    if (raw.startsWith('{')) {
      const rec = JSON.parse(raw.replace(/^\uFEFF/, ''))
      const pid = Number(rec && rec.pid)
      return Number.isFinite(pid) && pid > 0 ? { pid, startedAt: rec.startedAt, script: rec.script } : null
    }
    const pid = parseInt(raw, 10)
    return Number.isFinite(pid) && pid > 0 ? { pid } : null
  } catch { return null }
}

/** Accept both the old ISO string and the new epoch-seconds value. */
function parseStartedAt(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    if (/^\d+$/.test(value.trim())) return Number(value.trim())
    const ms = Date.parse(value.trim())
    if (Number.isFinite(ms)) return Math.floor(ms / 1000)
  }
  return null
}

function readPid() {
  const rec = readPidRecord()
  return rec ? rec.pid : 0
}

function alive(pid) {
  if (!pid) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

/**
 * PID 会被系统复用：杀进程前先确认它确实是 window-keeper.ps1。
 * 返回 "yes" / "no" / "unknown"：查询失败（超时、拒绝访问）不能被当成“不是守护”，
 * 否则会误删记录、另起一个守护，旧进程还在继续写状态。
 */
function keeperIdentity(pid) {
  if (!alive(pid)) return 'no'
  const rec = readPidRecord()
  try {
    // 先切 UTF-8 输出：用户名/安装路径常带中文，PowerShell 5.1 默认按控制台代码页
    // 写 stdout，Node 按 utf8 解码会得到乱码，CommandLine 里的脚本路径永远对不上，
    // 于是每次都把它判成"不是守护"，旧进程杀不掉、重启一次叠一个。
    const r = spawnSync(POWERSHELL, ['-NoProfile', '-Command',
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $p = Get-CimInstance Win32_Process -Filter "ProcessId=' + Number(pid) + '" -ErrorAction SilentlyContinue; if ($p) { "{0}|{1}" -f ([DateTimeOffset]$p.CreationDate).ToUnixTimeSeconds(), $p.CommandLine }'],
    { windowsHide: true, encoding: 'utf8', timeout: 8000 })
    if (r.error || r.status !== 0) return 'unknown'
    const out = String(r.stdout || '').trim()
    if (out === '') return 'unknown'
    const sep = out.indexOf('|')
    const created = sep >= 0 ? out.slice(0, sep).trim() : ''
    const cmdline = sep >= 0 ? out.slice(sep + 1) : ''
    if (!cmdline.includes('window-keeper.ps1') || !cmdline.includes(SCRIPT)) return 'no'
    if (rec && rec.startedAt !== undefined && created !== '') {
      const got = Number(created)
      const want = parseStartedAt(rec.startedAt)
      // 容差 3 秒：Get-Process 与 WMI 的创建时间精度不同，全等会误判
      if (Number.isFinite(got) && want !== null && Math.abs(got - want) > 3) return 'no'
    }
    return 'yes'
  } catch { return 'unknown' }
}

/**
 * 开机自启用 .lnk，而不是 .vbs：
 * 用户名/路径里可能有中文，而 WScript 按 ANSI 读 .vbs，UTF-8 写进去会变乱码、路径解析失败。
 * 快捷方式由 PowerShell 的 WScript.Shell COM 创建，内部按 Unicode 处理，不受代码页影响。
 */
function syncAutostart(on) {
  try {
    // 旧版用 .vbs / .lnk 自启，会在登录时另起一个守护，和插件自己的进程打架。
    // 现在守护跟着宿主走（宿主关掉就结束），这里只做清理，不再创建自启项。
    fs.rmSync(path.join(path.dirname(STARTUP_LNK), 'dsh-window-keeper.vbs'), { force: true })
    fs.rmSync(path.join(DATA_DIR, 'start-hidden.vbs'), { force: true })
    fs.rmSync(LAUNCH_VBS, { force: true })
    fs.rmSync(STARTUP_LNK, { force: true })
  } catch (err) {
    log('autostart cleanup failed: ' + err.message)
  }
}

/** 把 assets 里的脚本铺到数据目录；返回是否发生了更新 */
function ensureAssets() {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  const src = path.join(PACKAGE_ROOT, 'assets', 'window-keeper.ps1')
  const wanted = fs.readFileSync(src)
  let changed = true
  try { changed = !fs.readFileSync(SCRIPT).equals(wanted) } catch { changed = true }
  if (changed) fs.writeFileSync(SCRIPT, wanted)
  if (!fs.existsSync(CONFIG_FILE)) writeJson(CONFIG_FILE, DEFAULTS)
  syncAutostart(!!readConfig().autostart)
  return changed
}

function startKeeper(runEnsure = true) {
  try {
    const changed = runEnsure ? ensureAssets() : false
    const pid = readPid()
    // 脚本刚被更新过：旧守护还跑着旧代码，先停掉再起，否则升级永远不生效
    if (changed && alive(pid)) stopKeeper()
    const current = readPid()
    if (alive(current)) {
      // 身份查不清时按“它还在”处理：宁可这一轮不启动，也不能并排跑两个守护
      const identity = keeperIdentity(current)
      if (identity !== 'no') return { started: false, pid: current, deferred: identity === 'unknown' }
    }
    // 直接由宿主 spawn，带 windowsHide（CREATE_NO_WINDOW）：
    // 不弹控制台、不经过 wscript/WMI，也不会出现 Windows Terminal 黑框。
    const child = spawn(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', SCRIPT], {
      windowsHide: true,
      stdio: 'ignore'
    })
    child.on('error', (err) => log('spawn error: ' + err.message))
    child.unref()
    log('start requested')
    return { started: true, pid: 0 }
  } catch (err) {
    log('start failed: ' + err.message)
    return { started: false, pid: 0, error: err.message }
  }
}

function stopKeeper() {
  const pid = readPid()
  if (!alive(pid)) { try { fs.rmSync(PID_FILE, { force: true }) } catch {} ; return }
  const identity = keeperIdentity(pid)
  if (identity === 'no') {
    log('skip stop: pid ' + pid + ' is not a window keeper')
    try { fs.rmSync(PID_FILE, { force: true }) } catch {}
    return
  }
  if (identity === 'unknown') {
    // 查询失败：保留记录，不要凭空再起一个（旧守护可能还在跑）
    log('stop deferred: cannot verify pid ' + pid + ' (query failed)')
    return
  }
  try {
    process.kill(pid)
  } catch (err) {
    // 终止失败：记录必须留着，否则下轮会以为“没有守护”而再起一个
    log('stop failed: ' + err.message + ' (record kept)')
    return
  }
  // 终止请求已发出：等它真正退出再删记录
  setTimeout(() => {
    if (!alive(pid)) {
      try { fs.rmSync(PID_FILE, { force: true }) } catch {}
      log('stopped pid ' + pid)
    } else {
      log('stop timeout: pid ' + pid + ' still alive, record kept')
    }
  }, 1500).unref?.()
}

/**
 * 看门狗：可调间隔 + 一次性模式。
 * - watchdogSeconds=0     关闭
 * - watchdogSeconds>=30   常驻检查（默认 60 秒）
 * - watchdogOnce=true     只在启动后检查一次，检查完就停（不常驻）
 * 检查动作本身很轻：读 pid 文件 + 问一句进程活着没；发现没了才拉起守护。
 */
function scheduleWatchdog() {
  if (watchdogTimer) { try { clearTimeout(watchdogTimer) } catch {}; watchdogTimer = null }
  watchdogActive = false

  const cfg = readConfig()
  const secs = clampWatchdog(cfg.watchdogSeconds)
  if (!cfg.enabled) return
  if (!(secs > 0)) return

  const once = !!cfg.watchdogOnce
  const delay = once ? 10_000 : secs * 1000

  const tick = () => {
    try {
      if (readConfig().enabled && !alive(readPid())) {
        log('watchdog: keeper missing, restarting')
        startKeeper(false)
      }
    } catch (err) {
      log('watchdog error: ' + err.message)
    }
    if (once) { watchdogActive = false; watchdogTimer = null; return }
    watchdogTimer = setTimeout(tick, secs * 1000)
    if (watchdogTimer && typeof watchdogTimer.unref === 'function') watchdogTimer.unref()
  }

  watchdogTimer = setTimeout(tick, delay)
  if (watchdogTimer && typeof watchdogTimer.unref === 'function') watchdogTimer.unref()
  watchdogActive = true
}

function clampWatchdog(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.min(86400, Math.max(30, Math.round(n)))
}

/** 手动“立即恢复一次”。异步执行，绝不阻塞宿主的事件循环。 */
function applyOnce() {
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    let child
    try {
      child = spawn(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', SCRIPT, '-Apply'], {
        windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      resolve({ ok: false, error: error.message })
      return
    }
    const timer = setTimeout(() => { try { child.kill() } catch {} }, 20000)
    child.stdout.on('data', (d) => { out = (out + d).slice(-2000) })
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000) })
    child.on('error', (error) => { clearTimeout(timer); resolve({ ok: false, error: error.message }) })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ ok: code === 0, code, stdout: out, stderr: err })
    })
  })
}

function logTail(lines) {
  try {
    const text = fs.readFileSync(LOG_FILE, 'utf8')
    return text.trim().split(/\r?\n/).slice(-(lines || 20))
  } catch { return [] }
}

function snapshot() {
  const cfg = readConfig()
  const pid = readPid()
  return {
    ok: true,
    version: VERSION,
    dataDir: DATA_DIR,
    installed: fs.existsSync(SCRIPT),
    running: alive(pid),
    pid: pid || 0,
    watchdog: watchdogActive,
    watchdogSeconds: readConfig().watchdogSeconds,
    watchdogOnce: !!readConfig().watchdogOnce,
    config: cfg,
    autostart: fs.existsSync(STARTUP_LNK),
    state: readJson(STATE_FILE),
    log: logTail(20)
  }
}

function sendJson(res, code, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': String(body.length)
  })
  res.end(body)
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) { req.destroy(); resolve(''); return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => resolve(''))
  })
}

function apply(ctx) {
  const webServer = (typeof ctx.get === 'function' ? ctx.get('webServer') : undefined) || ctx.webServer
  if (!webServer || typeof webServer.register !== 'function') {
    ctx.logger?.warn?.('dsh-window-keeper: webServer unavailable, shell disabled')
    return
  }

  const disposers = []

  // 路由受 DSH 宿主准入保护：只有 DSH 页面内的同源请求（带会话）才放行；
  // 拿不到准入服务时按「拒绝」处理（503），绝不退化成放行。
  const admit = (req) => {
    let rejection
    try {
      const connection = typeof ctx.get === 'function' ? ctx.get('connection') : ctx.connection
      if (!connection || typeof connection.requestRejection !== 'function') {
        return { code: 503, message: 'DSH connection service unavailable' }
      }
      rejection = connection.requestRejection(req)
    } catch (err) {
      return { code: 503, message: 'DSH connection admission failed: ' + (err && err.message || err) }
    }
    if (rejection === undefined || rejection === null) return null
    if (rejection === 401 || rejection === 403) return { code: rejection, message: 'rejected by DSH connection admission' }
    return { code: 503, message: 'unexpected DSH admission result' }
  }

  const route = (path, handler) => {
    const guarded = (req, res) => {
      const rejection = admit(req)
      if (rejection) { sendJson(res, rejection.code, { ok: false, error: rejection.message }); return }
      return handler(req, res)
    }
    try { disposers.push(webServer.register({ kind: 'exact', path, handler: guarded })) } catch (err) { log('route failed: ' + err.message) }
  }

  route(ROUTE + '/state', (req, res) => {
    if ((req.method || 'GET').toUpperCase() !== 'GET') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
    try { sendJson(res, 200, snapshot()) } catch (err) { sendJson(res, 500, { ok: false, error: String(err.message || err) }) }
  })

  route(ROUTE + '/config', async (req, res) => {
    const method = (req.method || 'GET').toUpperCase()
    if (method === 'GET') { sendJson(res, 200, snapshot()); return }
    if (method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
    const text = await readBody(req)
    let payload = {}
    try { payload = text ? JSON.parse(text) : {} } catch { sendJson(res, 400, { ok: false, error: 'invalid json' }); return }
    try {
      const patch = payload && typeof payload.patch === 'object' ? payload.patch : payload
      const current = readConfig()
      const secs = patch.watchdogSeconds === undefined ? current.watchdogSeconds : clampWatchdog(patch.watchdogSeconds)
      const cfg = writeConfig({
        enabled: patch.enabled === undefined ? current.enabled : !!patch.enabled,
        autostart: patch.autostart === undefined ? current.autostart : !!patch.autostart,
        watchdogSeconds: secs,
        watchdogOnce: patch.watchdogOnce === undefined ? !!current.watchdogOnce : !!patch.watchdogOnce
      })
      syncAutostart(cfg.autostart)
      if (cfg.enabled) startKeeper()
      else stopKeeper()
      scheduleWatchdog()
      log('config ' + JSON.stringify(cfg))
      sendJson(res, 200, snapshot())
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err.message || err) })
    }
  })

  route(ROUTE + '/action', async (req, res) => {
    if ((req.method || 'GET').toUpperCase() !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
    const text = await readBody(req)
    let payload = {}
    try { payload = text ? JSON.parse(text) : {} } catch { sendJson(res, 400, { ok: false, error: 'invalid json' }); return }
    const action = payload && payload.action
    try {
      let result = {}
      if (action === 'apply') result = await applyOnce()
      else if (action === 'check') {
        // 一次性检查：拉一次、检查一次、立刻返回，不留任何常驻东西
        const wasRunning = alive(readPid())
        if (!wasRunning) { startKeeper(false); log('check: keeper missing, started') }
        result = { ok: true, wasRunning: wasRunning }
      }
      else if (action === 'restart') { stopKeeper(); startKeeper(); result = { ok: true } }
      else if (action === 'reinstall') { ensureAssets(); stopKeeper(); startKeeper(false); result = { ok: true, reinstalled: true } }
      else if (action === 'openDir') {
        try { spawn(EXPLORER, [DATA_DIR], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); result = { ok: true } }
        catch (err) { result = { ok: false, error: err.message } }
      } else {
        sendJson(res, 400, { ok: false, error: 'unknown action' }); return
      }
      sendJson(res, 200, Object.assign({}, snapshot(), result))
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err.message || err) })
    }
  })

  try {
    const changed = ensureAssets()
    if (readConfig().enabled) {
      // 脚本刚被更新过：先停旧守护再起，否则它一直跑旧代码
      if (changed && alive(readPid())) stopKeeper()
      startKeeper(false)
    }
    scheduleWatchdog()
  } catch (err) {
    log('boot failed: ' + err.message)
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const d of disposers.splice(0)) { try { if (typeof d === 'function') d() } catch {} }
      if (watchdogTimer) { try { clearInterval(watchdogTimer) } catch {}; watchdogTimer = null; watchdogActive = false }
      // 注意：这里刻意不停守护进程。宿主每次重启都会 dispose，停掉会让窗口记忆在重启后失效。
      // 想停用它走设置页的开关（写 config.json 后 stopKeeper）。
    })
  }
}

export { name, inject, apply }

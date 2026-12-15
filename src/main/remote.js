import { app } from 'electron'
import { randomBytes } from 'crypto'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { createServer } from 'http'
import { networkInterfaces } from 'os'
import { join } from 'path'
import QRCode from 'qrcode'

// "Phone link": while it is turned on, the app serves a small page on the home network.
// Opened on a phone (scan the QR code), it is a remote: what plays now, play/pause,
// previous/next, volume, "open this link on the computer" and "watch it on the phone".
// Every request needs the secret token from the QR code; off by default.

const PORTS = [47800, 47801, 47802, 47803]
let server = null
let address = ''
let state = { title: '', link: '', playing: false, live: false }
let onCommand = () => {}

function token() {
  const file = join(app.getPath('userData'), 'remote-token')
  try {
    if (existsSync(file)) {
      const t = readFileSync(file, 'utf8').trim()
      if (/^[a-z0-9]{16}$/.test(t)) return t
    }
  } catch {
    // a new one below
  }
  const t = randomBytes(12).toString('hex').slice(0, 16)
  writeFileSync(file, t)
  return t
}

// the address of this computer on the home network (Wi-Fi / Ethernet)
function lanAddress() {
  const all = Object.values(networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
  const home = all.find((a) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address))
  return (home || all[0])?.address || ''
}

const PAGE = (t) => `<!doctype html>
<html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Media Player — пульт</title>
<style>
:root{color-scheme:dark;--bg:#0b0c10;--s:#14161c;--s2:#1b1e26;--b:rgba(255,255,255,.08);--t:#eceef3;--t2:#a4aab8;--a:#5b8def}
*{box-sizing:border-box;margin:0}
body{background:var(--bg);color:var(--t);font:15px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:20px 16px 32px;max-width:520px;margin:0 auto}
h1{font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:var(--t2);font-weight:600;margin-bottom:10px}
.card{background:var(--s);border:1px solid var(--b);border-radius:18px;padding:16px;margin-bottom:16px}
.now{font-size:18px;font-weight:650;min-height:26px;word-break:break-word}
.live{display:inline-block;margin-top:6px;font-size:11px;font-weight:700;letter-spacing:.08em;color:#ff6b7d}
.row{display:flex;gap:10px;margin-top:14px}
button,a.btn{flex:1;height:54px;border:1px solid var(--b);border-radius:14px;background:var(--s2);color:var(--t);font:600 15px system-ui;display:flex;align-items:center;justify-content:center;text-decoration:none}
button.main{background:var(--a);border-color:transparent;color:#fff;font-size:18px}
button:active{transform:scale(.97)}
input{width:100%;height:50px;border-radius:14px;border:1px solid var(--b);background:var(--bg);color:var(--t);padding:0 14px;font:15px system-ui}
.note{color:var(--t2);font-size:13px;margin-top:10px;min-height:18px}
</style></head><body>
<h1>Сейчас на компьютере</h1>
<div class="card">
  <div class="now" id="now">Ничего не играет</div>
  <div class="live" id="live" hidden>В ЭФИРЕ</div>
  <div class="row">
    <button onclick="cmd('prev')">⏮</button>
    <button class="main" id="pp" onclick="cmd('toggle')">⏯</button>
    <button onclick="cmd('next')">⏭</button>
  </div>
  <div class="row">
    <button onclick="cmd('vol-down')">🔉 тише</button>
    <button onclick="cmd('vol-up')">🔊 громче</button>
  </div>
  <div class="row"><a class="btn" id="here" href="#" hidden>Смотреть на телефоне</a></div>
</div>
<h1>Открыть на компьютере</h1>
<div class="card">
  <input id="link" type="url" inputmode="url" placeholder="Вставь ссылку на видео">
  <div class="row"><button class="main" onclick="openLink()">Открыть на компьютере</button></div>
  <div class="note" id="note"></div>
</div>
<script>
const T = ${JSON.stringify(t)}
const $ = (id) => document.getElementById(id)
async function cmd(c, extra) {
  const r = await fetch('/api/cmd?t=' + T, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ cmd: c }, extra || {})) })
  if (!r.ok) throw new Error('HTTP ' + r.status)
  setTimeout(poll, 300)
}
async function openLink() {
  const v = $('link').value.trim()
  const m = v.match(/https?:\\/\\/\\S+/)
  if (!m) { $('note').textContent = 'Вставь ссылку, которая начинается с http'; return }
  try { await cmd('open', { url: m[0] }); $('note').textContent = 'Открываю на компьютере…'; $('link').value = '' }
  catch (e) { $('note').textContent = 'Не получилось: ' + e.message }
}
async function poll() {
  try {
    const s = await (await fetch('/api/state?t=' + T)).json()
    $('now').textContent = s.title || 'Ничего не играет'
    $('live').hidden = !s.live
    $('pp').textContent = s.playing ? '⏸' : '▶'
    $('here').hidden = !s.link
    if (s.link) $('here').href = s.link
  } catch (e) { $('now').textContent = 'Нет связи с компьютером' }
}
poll(); setInterval(poll, 2500)
</script></body></html>`

function handle(req, res, secret) {
  const url = new URL(req.url, 'http://x')
  if (url.searchParams.get('t') !== secret) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Нет доступа: открой страницу по QR-коду из приложения')
    return
  }
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(PAGE(secret))
  } else if (req.method === 'GET' && url.pathname === '/api/state') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(state))
  } else if (req.method === 'POST' && url.pathname === '/api/cmd') {
    let body = ''
    req.on('data', (d) => {
      body += d
      if (body.length > 8192) req.destroy()
    })
    req.on('end', () => {
      try {
        const msg = JSON.parse(body || '{}')
        const allowed = ['toggle', 'prev', 'next', 'vol-up', 'vol-down', 'open']
        if (!allowed.includes(msg.cmd)) throw new Error('unknown command')
        if (msg.cmd === 'open' && !/^https?:\/\/\S+$/i.test(String(msg.url || ''))) {
          throw new Error('bad link')
        }
        onCommand({ cmd: msg.cmd, url: msg.url ? String(msg.url) : '' })
        res.writeHead(204)
        res.end()
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end(String(e.message))
      }
    })
  } else {
    res.writeHead(404)
    res.end()
  }
}

function listen(port, secret) {
  return new Promise((resolve, reject) => {
    const s = createServer((req, res) => handle(req, res, secret))
    s.once('error', reject)
    s.listen(port, '0.0.0.0', () => resolve(s))
  })
}

// Starts the page (or returns the running one): { url, qr } where qr is a data: image.
export async function startRemote(commandHandler) {
  onCommand = commandHandler
  const secret = token()
  if (!server) {
    let lastError
    for (const port of PORTS) {
      try {
        server = await listen(port, secret)
        break
      } catch (e) {
        lastError = e
      }
    }
    if (!server) throw new Error('Не удалось открыть порт: ' + (lastError?.message || ''))
  }
  const ip = lanAddress()
  if (!ip) throw new Error('Компьютер не подключён к домашней сети')
  address = `http://${ip}:${server.address().port}/?t=${secret}`
  const qr = await QRCode.toDataURL(address, { margin: 1, width: 360 })
  return { url: address, qr }
}

export function stopRemote() {
  server?.close()
  server = null
  address = ''
}

export function setRemoteState(next) {
  state = { ...state, ...next }
}

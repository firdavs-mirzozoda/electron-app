import { app } from 'electron'
import { randomBytes } from 'crypto'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { createServer } from 'http'
import { networkInterfaces } from 'os'
import { join } from 'path'
import QRCode from 'qrcode'
import { createLink, newPairingKey } from './linkCore'

// "Phone link": the phone becomes a remote for the computer.
//  - Over the internet, from anywhere: the phone app pairs once with the QR code and
//    talks to the computer through public relay servers, end-to-end encrypted
//    (see linkCore.js). Works on mobile data and on a different Wi-Fi.
//  - On the home network: the same QR code opened by the phone's camera is a web page
//    with the same remote (no app needed). Every request needs the secret token.
// What the remote can do: what plays now, play/pause, previous/next, seek, volume,
// pick a video from the computer's lists (continue watching, queue, recommendations,
// search results…), search YouTube and play the result on the computer, "open this
// link on the computer" and "watch it on the phone".
// Off by default; once turned on it stays on across restarts until turned off.

const PORTS = [47800, 47801, 47802, 47803]
let server = null
let link = null
let linkOnline = false
let state = { title: '', img: '', link: '', playing: false, live: false, time: 0, duration: 0 }
let lists = []
let onCommand = () => {}
let searchVideos = async () => []
let phoneSeen = 0 // when the phone app last spoke; state is pushed only while it listens
let pushTimer = 0
let listsTimer = 0

const file = (name) => join(app.getPath('userData'), name)

function stored(name, valid, make) {
  try {
    if (existsSync(file(name))) {
      const v = readFileSync(file(name), 'utf8').trim()
      if (valid(v)) return v
    }
  } catch {
    // a new one below
  }
  const v = make()
  writeFileSync(file(name), v)
  return v
}

const token = () =>
  stored(
    'remote-token',
    (t) => /^[a-z0-9]{16}$/.test(t),
    () => randomBytes(12).toString('hex').slice(0, 16)
  )
const pairingCode = () =>
  stored('remote-link-key', (k) => /^[A-Za-z0-9_-]{43}$/.test(k), newPairingKey)

// the address of this computer on the home network (Wi-Fi / Ethernet)
function lanAddress() {
  const all = Object.values(networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
  const home = all.find((a) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address))
  return (home || all[0])?.address || ''
}

/* ---------- commands: from the web page and from the app alike ---------- */

const httpUrl = (s) => /^https?:\/\/\S+$/i.test(String(s || '')) && String(s).length < 2048
const cleanItem = (it) =>
  it && httpUrl(it.id)
    ? {
        id: String(it.id),
        title: String(it.title || '').slice(0, 300),
        img: httpUrl(it.img) ? String(it.img) : '',
        durations: String(it.durations || '').slice(0, 20),
        channel: String(it.channel || '').slice(0, 120),
        channelId: String(it.channelId || '').slice(0, 64),
        siteId: String(it.siteId || '').slice(0, 40)
      }
    : null

// returns an error text, or '' when the command went to the player
function runCommand(msg) {
  const cmd = String(msg?.cmd || '')
  if (['toggle', 'prev', 'next', 'vol-up', 'vol-down'].includes(cmd)) {
    onCommand({ cmd })
  } else if (cmd === 'seek') {
    const by = Number(msg.by)
    if (!Number.isFinite(by) || Math.abs(by) > 3600) return 'bad seek'
    onCommand({ cmd, by })
  } else if (cmd === 'open') {
    const item = cleanItem(msg.item) || (httpUrl(msg.url) ? cleanItem({ id: msg.url }) : null)
    if (!item) return 'bad link'
    onCommand({ cmd, url: item.id, item })
  } else {
    return 'unknown command'
  }
  return ''
}

async function search(q) {
  const query = String(q || '')
    .trim()
    .slice(0, 120)
  if (!query) return []
  return (await searchVideos(query)).slice(0, 24).map(cleanItem).filter(Boolean)
}

/* ---------- the home-network web page ---------- */

const PAGE = (t) => `<!doctype html>
<html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Media Player — пульт</title>
<style>
:root{color-scheme:dark;--bg:#0b0c10;--s:#14161c;--s2:#1b1e26;--b:rgba(255,255,255,.08);--t:#eceef3;--t2:#a4aab8;--a:#5b8def}
*{box-sizing:border-box;margin:0}
body{background:var(--bg);color:var(--t);font:15px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:20px 16px 32px;max-width:560px;margin:0 auto}
h1{font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:var(--t2);font-weight:600;margin:4px 0 10px}
.card{background:var(--s);border:1px solid var(--b);border-radius:18px;padding:16px;margin-bottom:16px}
.nowbox{display:flex;gap:12px;align-items:center}
.nowbox img{width:96px;height:54px;border-radius:8px;object-fit:cover;background:#000;flex:none}
.now{font-size:17px;font-weight:650;min-height:24px;word-break:break-word}
.live{display:inline-block;margin-top:4px;font-size:11px;font-weight:700;letter-spacing:.08em;color:#ff6b7d}
.bar{height:4px;border-radius:2px;background:var(--s2);margin-top:12px;overflow:hidden}.bar i{display:block;height:100%;background:var(--a);width:0}
.row{display:flex;gap:10px;margin-top:12px}
button,a.btn{flex:1;height:50px;border:1px solid var(--b);border-radius:14px;background:var(--s2);color:var(--t);font:600 15px system-ui;display:flex;align-items:center;justify-content:center;text-decoration:none}
button.main{background:var(--a);border-color:transparent;color:#fff;font-size:18px}
button:active{transform:scale(.97)}
input{width:100%;height:48px;border-radius:14px;border:1px solid var(--b);background:var(--bg);color:var(--t);padding:0 14px;font:15px system-ui}
.note{color:var(--t2);font-size:13px;margin-top:8px;min-height:18px}
.tabs{display:flex;gap:8px;overflow-x:auto;padding-bottom:10px}
.tabs button{flex:none;height:36px;padding:0 14px;border-radius:999px;font-size:13px}
.tabs button.on{background:var(--a);color:#fff;border-color:transparent}
.list{display:flex;flex-direction:column;gap:10px}
.item{display:flex;gap:10px;align-items:center;cursor:pointer;padding:4px;border-radius:12px}
.item:active{background:var(--s2)}
.item img{width:120px;height:68px;border-radius:8px;object-fit:cover;background:#000;flex:none}
.item b{font-size:14px;font-weight:600;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.item small{color:var(--t2);font-size:12px}
</style></head><body>
<h1>Сейчас на компьютере</h1>
<div class="card">
  <div class="nowbox"><img id="cover" hidden alt=""><div><div class="now" id="now">Ничего не играет</div><div class="live" id="live" hidden>В ЭФИРЕ</div></div></div>
  <div class="bar"><i id="bar"></i></div>
  <div class="row">
    <button onclick="cmd('prev')">⏮</button>
    <button onclick="cmd('seek',{by:-10})">−10</button>
    <button class="main" id="pp" onclick="cmd('toggle')">⏯</button>
    <button onclick="cmd('seek',{by:10})">+10</button>
    <button onclick="cmd('next')">⏭</button>
  </div>
  <div class="row">
    <button onclick="cmd('vol-down')">🔉 тише</button>
    <button onclick="cmd('vol-up')">🔊 громче</button>
  </div>
  <div class="row"><a class="btn" id="here" href="#" hidden>Смотреть на телефоне</a></div>
</div>
<h1>Выбрать видео</h1>
<div class="card">
  <form onsubmit="event.preventDefault();find()"><input id="q" type="search" placeholder="Поиск на YouTube"></form>
  <div class="tabs" id="tabs" style="margin-top:12px"></div>
  <div class="list" id="list"></div>
  <div class="note" id="lnote"></div>
</div>
<h1>Открыть ссылку на компьютере</h1>
<div class="card">
  <input id="link" type="url" inputmode="url" placeholder="Вставь ссылку на видео">
  <div class="row"><button class="main" onclick="openLink()">Открыть на компьютере</button></div>
  <div class="note" id="note"></div>
</div>
<script>
const T = ${JSON.stringify(t)}
const $ = (id) => document.getElementById(id)
let lists = [], tab = '', found = null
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
function esc(s) { return String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]) }
function render() {
  const all = (found ? [{ id: 'found', title: 'Найдено', items: found }] : []).concat(lists)
  if (!all.some((l) => l.id === tab)) tab = all[0] ? all[0].id : ''
  $('tabs').innerHTML = all.map((l) => '<button class="' + (l.id === tab ? 'on' : '') + '" data-t="' + esc(l.id) + '">' + esc(l.title) + '</button>').join('')
  const cur = all.find((l) => l.id === tab)
  const items = cur ? cur.items : []
  $('list').innerHTML = items.map((it, i) => '<div class="item" data-i="' + i + '"><img loading="lazy" src="' + esc(it.img) + '" alt=""><div><b>' + esc(it.title || it.id) + '</b><small>' + esc([it.channel, it.durations].filter(Boolean).join(' · ')) + '</small></div></div>').join('')
  $('lnote').textContent = all.length ? '' : 'На компьютере пока нет списков — найди видео поиском'
  $('tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) { tab = b.dataset.t; render() } }
  $('list').onclick = async (e) => { const d = e.target.closest('.item'); if (!d) return; const it = items[+d.dataset.i]; try { await cmd('open', { item: it }); $('lnote').textContent = 'Включаю «' + (it.title || 'видео') + '» на компьютере' } catch (err) { $('lnote').textContent = 'Не получилось: ' + err.message } }
}
async function find() {
  const q = $('q').value.trim(); if (!q) { found = null; render(); return }
  $('lnote').textContent = 'Ищу…'
  try { found = await (await fetch('/api/search?t=' + T + '&q=' + encodeURIComponent(q))).json(); tab = 'found'; render() }
  catch (e) { $('lnote').textContent = 'Поиск не удался' }
}
async function loadLists() { try { lists = await (await fetch('/api/lists?t=' + T)).json(); render() } catch (e) {} }
async function poll() {
  try {
    const s = await (await fetch('/api/state?t=' + T)).json()
    $('now').textContent = s.title || 'Ничего не играет'
    $('live').hidden = !s.live
    $('pp').textContent = s.playing ? '⏸' : '▶'
    $('cover').hidden = !s.img; if (s.img) $('cover').src = s.img
    $('bar').style.width = s.duration ? Math.min(100, s.time / s.duration * 100) + '%' : '0'
    $('here').hidden = !s.link
    if (s.link) $('here').href = s.link
  } catch (e) { $('now').textContent = 'Нет связи с компьютером' }
}
poll(); setInterval(poll, 2500); loadLists(); setInterval(loadLists, 15000)
</script></body></html>`

const json = (res, data) => {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data))
}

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
    json(res, state)
  } else if (req.method === 'GET' && url.pathname === '/api/lists') {
    json(res, lists)
  } else if (req.method === 'GET' && url.pathname === '/api/search') {
    search(url.searchParams.get('q')).then(
      (items) => json(res, items),
      () => json(res, [])
    )
  } else if (req.method === 'POST' && url.pathname === '/api/cmd') {
    let body = ''
    req.on('data', (d) => {
      body += d
      if (body.length > 16384) req.destroy()
    })
    req.on('end', () => {
      let error
      try {
        error = runCommand(JSON.parse(body || '{}'))
      } catch {
        error = 'bad request'
      }
      if (error) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end(error)
      } else {
        res.writeHead(204)
        res.end()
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

/* ---------- the internet link (for the phone app) ---------- */

const phoneListening = () => Date.now() - phoneSeen < 3 * 60 * 1000

function onLinkMessage(msg) {
  phoneSeen = Date.now()
  if (msg.t === 'hello') {
    link.send({ t: 'state', state })
    link.send({ t: 'lists', lists })
  } else if (msg.t === 'cmd') {
    const error = runCommand(msg)
    link.send({ t: 'ack', id: msg.id, error })
  } else if (msg.t === 'search') {
    search(msg.q).then(
      (items) => link?.send({ t: 'results', id: msg.id, q: msg.q, items }),
      (e) =>
        link?.send({
          t: 'results',
          id: msg.id,
          q: msg.q,
          items: [],
          error: String(e?.message || e)
        })
    )
  }
}

function startLink() {
  if (link) return
  link = createLink({
    code: pairingCode(),
    role: 'pc',
    onMessage: onLinkMessage,
    onStatus: (online) => (linkOnline = online)
  })
}

/* ---------- on / off ---------- */

const ON_FLAG = 'remote-on'

// Starts the remote (or returns the running one): { url, qr, code, online }.
// handlers: { command(cmd), search(q) -> items }
export async function startRemote(handlers) {
  onCommand = handlers.command
  searchVideos = handlers.search
  writeFileSync(file(ON_FLAG), '1')
  startLink()
  const secret = token()
  if (!server) {
    for (const port of PORTS) {
      try {
        server = await listen(port, secret)
        break
      } catch {
        // the next port
      }
    }
  }
  const code = pairingCode()
  const ip = lanAddress()
  // one QR for both: the camera opens the home-network page, the app reads the key after #k=
  const url = server && ip ? `http://${ip}:${server.address().port}/?t=${secret}` : ''
  const qrText = url ? `${url}#k=${code}` : `mplink:${code}`
  const qr = await QRCode.toDataURL(qrText, { margin: 1, width: 360 })
  return { url, qr, code, online: linkOnline }
}

// at start-up: back on if it was on when the app closed
export function resumeRemote(handlers) {
  if (existsSync(file(ON_FLAG))) startRemote(handlers).catch(() => {})
}

export const remoteStatus = () => ({ on: !!link, online: linkOnline })

// `forget`: turned off by the user (stays off after a restart)
export function stopRemote(forget = false) {
  server?.close()
  server = null
  link?.close()
  link = null
  linkOnline = false
  if (forget) {
    try {
      unlinkSync(file(ON_FLAG))
    } catch {
      // was not on
    }
  }
}

// a new pairing code: phones paired before lose access
export async function resetPairing(handlers) {
  stopRemote()
  try {
    unlinkSync(file('remote-link-key'))
  } catch {
    // none yet
  }
  return startRemote(handlers)
}

export function setRemoteState(next) {
  const was = state
  state = { ...state, ...next }
  if (!link || !phoneListening()) return
  // play/pause and a new video at once; the clock at most every few seconds
  const big = was.title !== state.title || was.playing !== state.playing || was.img !== state.img
  const send = () => {
    pushTimer = 0
    link?.send({ t: 'state', state })
  }
  if (big) {
    clearTimeout(pushTimer)
    pushTimer = setTimeout(send, 150)
  } else if (!pushTimer) {
    pushTimer = setTimeout(send, 2500)
  }
}

let listsJson = '[]'
export function setRemoteLists(next) {
  const json = JSON.stringify(Array.isArray(next) ? next : [])
  if (json === listsJson) return // re-sent on every progress save; only changes go out
  listsJson = json
  lists = JSON.parse(json)
  if (!link || !phoneListening()) return
  clearTimeout(listsTimer)
  listsTimer = setTimeout(() => link?.send({ t: 'lists', lists }), 1200)
}

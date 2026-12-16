import nacl from 'tweetnacl'

// "Phone link" over the internet, shared by the desktop app and the phone app
// (the same file is in both projects: src/main/linkCore.js and mobile/src/api/linkCore.js).
//
// The computer and the phone meet on free public MQTT servers (two at once, so one
// going down changes nothing). They pair once with a QR code that carries a random
// 32-byte key. From it both derive:
//   - the channel names, so they find each other,
//   - the encryption key: every message is sealed with XSalsa20-Poly1305 (tweetnacl),
//     so the servers only ever see random bytes, and nobody without the QR code can
//     read or send commands.
// Messages are small JSON objects; one older than five minutes or seen before is dropped.

export const BROKERS = ['wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt']

// UTF-8 by hand: the phone's JS engine may lack TextEncoder / TextDecoder
const enc = {
  encode(text) {
    const out = []
    for (const ch of String(text)) {
      let c = ch.codePointAt(0)
      if (c < 0x80) out.push(c)
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63))
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
      else {
        out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
      }
    }
    return new Uint8Array(out)
  }
}
const dec = {
  decode(bytes) {
    let out = ''
    for (let i = 0; i < bytes.length; ) {
      const b = bytes[i++]
      let c
      if (b < 0x80) c = b
      else if (b < 0xe0) c = ((b & 31) << 6) | (bytes[i++] & 63)
      else if (b < 0xf0) c = ((b & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63)
      else {
        c =
          ((b & 7) << 18) | ((bytes[i++] & 63) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63)
      }
      out += String.fromCodePoint(c)
    }
    return out
  }
}

/* ---------- keys ---------- */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

export function toB64(bytes) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0)
    const chars = Math.ceil((Math.min(3, bytes.length - i) * 8) / 6)
    for (let k = 0; k < chars; k++) out += B64[(n >> (18 - 6 * k)) & 63]
  }
  return out
}

export function fromB64(s) {
  const out = []
  let n = 0
  let bits = 0
  for (const c of String(s)) {
    const v = B64.indexOf(c)
    if (v < 0) throw new Error('bad code')
    n = (n << 6) | v
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((n >> bits) & 255)
    }
  }
  return new Uint8Array(out)
}

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

// random bytes: the platform's secure source where there is one
export function randomBytes(n) {
  const out = new Uint8Array(n)
  if (globalThis.crypto?.getRandomValues) return globalThis.crypto.getRandomValues(out)
  // no secure source: a nonce only has to be unique, which time + randomness gives
  const t = Date.now()
  for (let i = 0; i < n; i++) out[i] = i < 6 ? (t / 2 ** (8 * i)) & 255 : (Math.random() * 256) | 0
  return out
}

export const newPairingKey = () => toB64(randomBytes(32))

// the pairing code in a QR (or typed): 43 characters; found inside any text
export function findPairingKey(text) {
  const m = /(?:[#?&]k=|^)([A-Za-z0-9_-]{43})(?:$|[&\s])/.exec(String(text || '').trim())
  return m ? m[1] : ''
}

function derive(code) {
  const raw = fromB64(code)
  if (raw.length !== 32) throw new Error('bad code')
  const h = nacl.hash(new Uint8Array([...enc.encode('media-player-link:'), ...raw]))
  return { key: h.slice(0, 32), topic: 'mplink/' + hex(h.slice(32, 52)) }
}

function seal(obj, key) {
  const nonce = randomBytes(24)
  const box = nacl.secretbox(enc.encode(JSON.stringify(obj)), nonce, key)
  const out = new Uint8Array(24 + box.length)
  out.set(nonce)
  out.set(box, 24)
  return out
}

function open(bytes, key) {
  if (bytes.length < 40) return null
  const plain = nacl.secretbox.open(bytes.subarray(24), bytes.subarray(0, 24), key)
  if (!plain) return null
  try {
    return { msg: JSON.parse(dec.decode(plain)), nonce: hex(bytes.subarray(0, 24)) }
  } catch {
    return null
  }
}

/* ---------- a small MQTT 3.1.1 client over WebSocket (QoS 0 only) ---------- */

const str = (s) => {
  const b = enc.encode(s)
  return [b.length >> 8, b.length & 255, ...b]
}
function packet(head, body) {
  const len = []
  let n = body.length
  do {
    let d = n % 128
    n = Math.floor(n / 128)
    if (n) d |= 128
    len.push(d)
  } while (n)
  const out = new Uint8Array(1 + len.length + body.length)
  out[0] = head
  out.set(len, 1)
  out.set(body, 1 + len.length)
  return out
}

class Broker {
  constructor(url, topic, onPayload, onChange) {
    Object.assign(this, { url, topic, onPayload, onChange })
    this.ws = null
    this.up = false
    this.closed = false
    this.retry = 1000
    this.buf = new Uint8Array(0)
    this.connect()
  }

  connect() {
    if (this.closed) return
    let ws
    try {
      ws = new WebSocket(this.url, 'mqtt')
    } catch {
      return this.later()
    }
    this.ws = ws
    ws.binaryType = 'arraybuffer'
    ws.onopen = () => {
      const id = 'mp' + hex(randomBytes(8))
      // clean session, keep-alive 30 s
      ws.send(packet(0x10, [...str('MQTT'), 4, 2, 0, 30, ...str(id)]))
    }
    ws.onmessage = (e) => this.read(new Uint8Array(e.data))
    ws.onerror = () => {}
    ws.onclose = () => {
      clearInterval(this.ping)
      if (this.ws !== ws) return
      this.ws = null
      if (this.up) {
        this.up = false
        this.onChange()
      }
      this.later()
    }
  }

  later() {
    if (this.closed) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.connect(), this.retry)
    this.retry = Math.min(this.retry * 2, 30000)
  }

  // a WebSocket message may hold several packets, or part of one
  read(chunk) {
    const all = new Uint8Array(this.buf.length + chunk.length)
    all.set(this.buf)
    all.set(chunk, this.buf.length)
    let i = 0
    while (i + 2 <= all.length) {
      let len = 0
      let mult = 1
      let j = i + 1
      let done = false
      while (j < all.length) {
        const d = all[j++]
        len += (d & 127) * mult
        mult *= 128
        if (!(d & 128)) {
          done = true
          break
        }
      }
      if (!done || j + len > all.length) break
      this.handle(all[i], all.subarray(j, j + len))
      i = j + len
    }
    this.buf = all.slice(i)
  }

  handle(head, body) {
    const type = head >> 4
    if (type === 2) {
      // CONNACK
      if (body[1] !== 0) return this.ws?.close()
      this.ws.send(packet(0x82, [0, 1, ...str(this.topic.sub), 0]))
    } else if (type === 9) {
      // SUBACK
      this.up = true
      this.retry = 1000
      clearInterval(this.ping)
      this.ping = setInterval(() => this.ws?.send(new Uint8Array([0xc0, 0])), 25000)
      this.onChange()
    } else if (type === 3) {
      // PUBLISH (QoS 0: topic, then the payload)
      const tlen = (body[0] << 8) | body[1]
      this.onPayload(body.slice(2 + tlen))
    }
  }

  publish(payload) {
    if (!this.up || !this.ws) return false
    this.ws.send(packet(0x30, [...str(this.topic.pub), ...payload]))
    return true
  }

  close() {
    this.closed = true
    clearTimeout(this.timer)
    clearInterval(this.ping)
    const ws = this.ws
    this.ws = null
    if (ws) {
      try {
        ws.send(new Uint8Array([0xe0, 0]))
        ws.close()
      } catch {
        // already gone
      }
    }
  }
}

/* ---------- the link ---------- */

// role 'pc' listens on ".../pc" and sends to ".../phone"; role 'phone' the other way.
//   onMessage(msg)   — a message from the other side (already checked and decrypted)
//   onStatus(online) — whether at least one server is connected
export function createLink({ code, role, onMessage, onStatus = () => {} }) {
  const { key, topic } = derive(code)
  const me = role === 'pc' ? 'pc' : 'phone'
  const other = me === 'pc' ? 'phone' : 'pc'
  const seen = new Map()
  let online = false

  const receive = (bytes) => {
    const r = open(bytes, key)
    if (!r || seen.has(r.nonce) || r.msg?.from !== other) return
    if (Math.abs(Date.now() - Number(r.msg.at || 0)) > 5 * 60 * 1000) return
    seen.set(r.nonce, Date.now())
    if (seen.size > 500) seen.delete(seen.keys().next().value)
    onMessage(r.msg)
  }
  const changed = () => {
    const now = brokers.some((b) => b.up)
    if (now !== online) {
      online = now
      onStatus(online)
    }
  }
  const t = { sub: `${topic}/${me}`, pub: `${topic}/${other}` }
  const brokers = BROKERS.map((url) => new Broker(url, t, receive, changed))

  return {
    // the same message goes out on every server; the other side keeps the first copy
    send(msg) {
      const payload = seal({ ...msg, from: me, at: Date.now() }, key)
      return brokers.map((b) => b.publish(payload)).some(Boolean)
    },
    get online() {
      return online
    },
    close() {
      brokers.forEach((b) => b.close())
    }
  }
}

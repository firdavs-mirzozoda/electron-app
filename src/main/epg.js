import { net } from 'electron'
import { gunzipSync } from 'zlib'

// The TV guide ("what is on now / next") from an XMLTV file: the one an IPTV playlist
// names in its header (url-tvg), or, for the free channels, epg.pw's file for the
// country. A channel is found by its tvg-id, or else by its name.

const TTL = 3 * 60 * 60 * 1000
const KEEP = 3 // guides kept in memory (a big country's file is tens of MB of text)
const guides = new Map() // url -> { time, xml, ids: Set, byName: Map(norm name -> id) }

export const countryGuideUrl = (code) =>
  code ? `https://epg.pw/xmltv/epg_${(code === 'uk' ? 'gb' : code).toUpperCase()}.xml.gz` : ''

// "Первый канал HD", "Pervyy Kanal (1080p)" -> comparable keys
function norm(s) {
  return String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, '')
    .replace(/\b(hd|sd|fhd|uhd|4k|tv|тв|channel|канал)\b/g, '')
    .replace(/[^0-9a-zа-яё]+/g, '')
}

const unescape = (s) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

async function loadGuide(url) {
  const known = guides.get(url)
  if (known && Date.now() - known.time < TTL) return known
  const res = await net.fetch(url, { signal: AbortSignal.timeout(180000) })
  if (!res.ok) throw new Error('Программа передач не загрузилась: ' + res.status)
  let buf = Buffer.from(await res.arrayBuffer())
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf)
  const xml = buf.toString('utf8')

  const ids = new Set()
  const byName = new Map()
  for (const m of xml.matchAll(/<channel\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/channel>/g)) {
    const id = unescape(m[1])
    ids.add(id)
    for (const d of m[2].matchAll(/<display-name[^>]*>([^<]+)<\/display-name>/g)) {
      const key = norm(unescape(d[1]))
      if (key && !byName.has(key)) byName.set(key, id)
    }
  }
  const guide = { time: Date.now(), xml, ids, byName }
  guides.set(url, guide)
  while (guides.size > KEEP) guides.delete(guides.keys().next().value)
  return guide
}

// "20261208193000 +0300" -> ms
function xmltvTime(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{4})?/.exec(s || '')
  if (!m) return NaN
  const [, y, mo, d, h, mi, se = '00', tz = '+0000'] = m
  const offset = (tz[0] === '-' ? -1 : 1) * (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(3, 5)))
  return Date.UTC(+y, +mo - 1, +d, +h, +mi, +se) - offset * 60000
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// The programmes of a channel from a little before now to 12 hours ahead:
// [{ start, stop, title }] (ms), or null when the guide does not know the channel.
export async function guideFor({ url, tvgId, name }) {
  if (!/^https?:\/\//i.test(String(url || ''))) return null
  const g = await loadGuide(url)
  const id = (tvgId && g.ids.has(tvgId) && tvgId) || g.byName.get(norm(name))
  if (!id) return null
  const from = Date.now() - 3 * 60 * 60 * 1000
  const to = Date.now() + 12 * 60 * 60 * 1000
  const out = []
  const re = new RegExp(
    `<programme\\s+([^>]*channel="${escapeRe(id)}"[^>]*)>([\\s\\S]*?)</programme>`,
    'g'
  )
  for (const m of g.xml.matchAll(re)) {
    const start = xmltvTime(/start="([^"]+)"/.exec(m[1])?.[1])
    const stop = xmltvTime(/stop="([^"]+)"/.exec(m[1])?.[1])
    if (!(stop > from && start < to)) continue
    const title = unescape(/<title[^>]*>([^<]*)<\/title>/.exec(m[2])?.[1] || '').trim()
    if (title) out.push({ start, stop, title })
  }
  return out.sort((a, b) => a.start - b.start)
}

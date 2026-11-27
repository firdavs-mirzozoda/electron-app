import { app, net } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'

// Live TV channels of every country: the open iptv-org playlists (no key needed).
// Two lists are read — grouped by country and grouped by category — and joined by
// stream URL, so a channel knows both. Adult channels are dropped.
const BASE = 'https://iptv-org.github.io/iptv/'
const BY_COUNTRY = BASE + 'index.country.m3u'
const BY_CATEGORY = BASE + 'index.category.m3u'

const CACHE_TTL = 6 * 60 * 60 * 1000
const ADULT_CATEGORY = /^xxx$/i
const ADULT_NAME = /\b(xxx|porn|erotic|playboy|hustler|penthouse|brazzers|dorcel)\b/i

const cacheFile = () => join(app.getPath('userData'), 'tv-channels.json')

function readCache() {
  try {
    if (!existsSync(cacheFile())) return null
    return JSON.parse(readFileSync(cacheFile(), 'utf8'))
  } catch {
    return null
  }
}

function writeCache(channels) {
  try {
    writeFileSync(cacheFile(), JSON.stringify({ time: Date.now(), channels }))
  } catch (e) {
    console.warn('tv cache not written:', e)
  }
}

// #EXTINF:-1 key="value" key="value",Channel name   (values may contain commas)
const ATTR = /\s+([\w-]+)="([^"]*)"/y

function parseM3u(text) {
  const items = []
  let cur = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXTINF')) {
      const head = line.slice(8)
      const attrs = {}
      let pos = head.indexOf(' ')
      if (pos < 0) pos = head.indexOf(',')
      ATTR.lastIndex = pos
      let m
      while ((m = ATTR.exec(head))) {
        attrs[m[1]] = m[2]
        pos = ATTR.lastIndex
      }
      cur = { attrs, name: head.slice(head.indexOf(',', pos) + 1).trim(), url: '' }
    } else if (line.startsWith('#EXTVLCOPT:') && cur) {
      const [key, ...rest] = line.slice(11).split('=')
      const value = rest.join('=')
      if (key === 'http-referrer') cur.referrer = value
      else if (key === 'http-user-agent') cur.userAgent = value
    } else if (!line.startsWith('#') && cur) {
      cur.url = line
      items.push(cur)
      cur = null
    }
  }
  return items
}

// "Name (720p) [Geo-blocked]" -> { name: 'Name', quality: '720p', geo: true }
function cleanName(full) {
  let name = full
  let quality = ''
  let geo = false
  name = name.replace(/\((\d{3,4}p)\)/gi, (_, q) => {
    quality = q
    return ''
  })
  name = name.replace(/\[([^\]]*)\]/g, (_, tag) => {
    if (/geo/i.test(tag)) geo = true
    return ''
  })
  return { name: name.replace(/\s{2,}/g, ' ').trim() || full, quality, geo }
}

// net.fetch goes through Chromium's network stack (system proxy, DNS), which Node's
// own fetch does not — behind some networks only this one gets through.
async function download(url) {
  const res = await net.fetch(url, { signal: AbortSignal.timeout(90000) })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  return res.text()
}

// category -> channels, plus the adult ones to drop (the lists should not have any)
async function fetchCategories() {
  const categories = new Map() // url -> Set(category)
  const adult = new Set()
  for (const it of parseM3u(await download(BY_CATEGORY))) {
    const group = it.attrs['group-title'] || ''
    if (ADULT_CATEGORY.test(group)) {
      adult.add(it.url)
      continue
    }
    if (!categories.has(it.url)) categories.set(it.url, new Set())
    if (group && !/^undefined$/i.test(group)) categories.get(it.url).add(group)
  }
  return { categories, adult }
}

function buildChannels(countryText, { categories, adult }) {
  // the most common ".xx" suffix of the channel ids tells a country's code
  const codeVotes = new Map()
  const channels = []
  const seen = new Set()
  for (const it of parseM3u(countryText)) {
    if (!/^https?:\/\//i.test(it.url) || seen.has(it.url) || adult.has(it.url)) continue
    const { name, quality, geo } = cleanName(it.name)
    if (ADULT_NAME.test(name)) continue
    seen.add(it.url)

    const country = it.attrs['group-title'] || 'Undefined'
    const suffix = /\.([a-z]{2})(?:@|$)/i.exec(it.attrs['tvg-id'] || '')?.[1]?.toLowerCase()
    if (suffix) {
      const votes = codeVotes.get(country) || new Map()
      votes.set(suffix, (votes.get(suffix) || 0) + 1)
      codeVotes.set(country, votes)
    }
    channels.push({
      id: it.url,
      url: it.url,
      name,
      quality,
      geo,
      country,
      logo: it.attrs['tvg-logo'] || '',
      categories: [...(categories.get(it.url) || [])],
      referrer: it.referrer || it.attrs['http-referrer'] || '',
      userAgent: it.userAgent || it.attrs['http-user-agent'] || ''
    })
  }

  const codeOf = new Map()
  for (const [country, votes] of codeVotes) {
    codeOf.set(country, [...votes.entries()].sort((a, b) => b[1] - a[1])[0][0])
  }
  for (const ch of channels) ch.code = codeOf.get(ch.country) || ''
  return channels
}

let memory = null

function remember(channels) {
  memory = { time: Date.now(), channels }
  writeCache(channels)
  return channels
}

// Both lists, then the result is kept. Used for the first run's second half and to
// renew an old copy; `notify` tells the page that fresh data is ready.
async function refresh(notify) {
  try {
    const [countryText, cats] = await Promise.all([
      download(BY_COUNTRY),
      fetchCategories().catch((e) => {
        console.warn('tv categories unavailable:', e.message)
        return { categories: new Map(), adult: new Set() }
      })
    ])
    const channels = buildChannels(countryText, cats)
    if (channels.length) {
      remember(channels)
      notify?.()
    }
  } catch (e) {
    console.warn('tv list not renewed:', e.message)
  }
}

// Channels for the page. A saved copy is shown at once (and renewed in the background
// when it is old); on the very first run the country list alone is enough to show
// everything, and the categories arrive a little later.
export async function loadChannels(notify) {
  if (memory && Date.now() - memory.time < CACHE_TTL) return memory.channels

  const cached = readCache()
  if (cached?.channels?.length) {
    memory = cached
    if (Date.now() - cached.time >= CACHE_TTL) refresh(notify)
    return cached.channels
  }

  const channels = buildChannels(await download(BY_COUNTRY), {
    categories: new Map(),
    adult: new Set()
  })
  if (!channels.length) throw new Error('пустой список')
  // not saved yet: a copy without categories would be served for hours
  memory = { time: 0, channels }
  refresh(notify)
  return channels
}

// A playlist the user added (an M3U link, e.g. from their IPTV provider). Whatever is
// in it is theirs: nothing is filtered, every http(s) stream becomes a channel.
export async function loadPlaylist(url) {
  if (!/^https?:\/\//i.test(String(url || ''))) {
    throw new Error('Нужна ссылка, которая начинается с http:// или https://')
  }
  const text = await download(url)
  if (!/#EXTM3U|#EXTINF/i.test(text)) throw new Error('Это не M3U-плейлист')
  const channels = []
  const seen = new Set()
  for (const it of parseM3u(text)) {
    if (!/^https?:\/\//i.test(it.url) || seen.has(it.url)) continue
    seen.add(it.url)
    const { name, quality, geo } = cleanName(it.name)
    const group = (it.attrs['group-title'] || '').trim()
    channels.push({
      id: it.url,
      url: it.url,
      name,
      quality,
      geo,
      country: '',
      code: '',
      logo: it.attrs['tvg-logo'] || '',
      categories: group ? [group] : [],
      referrer: it.referrer || it.attrs['http-referrer'] || '',
      userAgent: it.userAgent || it.attrs['http-user-agent'] || ''
    })
  }
  if (!channels.length) throw new Error('В плейлисте нет каналов')
  return channels
}

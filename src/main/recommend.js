// Candidates for the recommendations, fetched with yt-dlp (flat lists: fast, no streams):
//   search  — "ytsearchN:<query>"
//   mix     — YouTube's own mix for a video (its "radio"; music mostly, empty otherwise)
//   channel — the latest uploads of a channel
// Answers are cached for a few hours and only a few yt-dlp processes run at once.
import { execFile } from 'child_process'

const CACHE_MS = 3 * 60 * 60 * 1000
const MAX_PARALLEL = 3
const cache = new Map() // key -> { at, items }
let running = 0
const waiting = []

function slot() {
  if (running < MAX_PARALLEL) {
    running++
    return Promise.resolve()
  }
  return new Promise((resolve) => waiting.push(resolve)).then(() => running++)
}
function release() {
  running--
  waiting.shift()?.()
}

const fmtDur = (s) => {
  if (!s) return ''
  s = Math.round(s)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

function mapEntry(e) {
  const id = e.id
  if (!id || !/^[\w-]{11}$/.test(id)) return null
  if (e.live_status === 'is_live' || e.live_status === 'is_upcoming') return null
  return {
    id: `https://www.youtube.com/watch?v=${id}`,
    vid: id,
    title: e.title || '',
    img: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    duration: e.duration || 0,
    durations: fmtDur(e.duration),
    channel: e.channel || e.uploader || '',
    channelId: e.channel_id || '',
    views: e.view_count || 0,
    siteId: 'youtube'
  }
}

function target(req) {
  const n = Math.min(30, Math.max(4, Number(req.limit) || 15))
  if (req.kind === 'search') return [`ytsearch${n}:${String(req.q || '').slice(0, 120)}`, n]
  if (req.kind === 'mix' && /^[\w-]{11}$/.test(req.id || '')) {
    return [`https://www.youtube.com/watch?v=${req.id}&list=RD${req.id}`, n]
  }
  if (req.kind === 'channel' && /^UC[\w-]{22}$/.test(req.id || '')) {
    return [`https://www.youtube.com/channel/${req.id}/videos`, n]
  }
  return [null, 0]
}

export function createRecommender(ytDlpPath, userAgent) {
  return async function fetchCandidates(req) {
    const [url, n] = target(req || {})
    if (!url) return []
    const key = req.kind + ':' + url
    const hit = cache.get(key)
    // fresh: the user pressed "refresh" — ask again (an answer older than 10 min)
    const maxAge = req.fresh ? 10 * 60 * 1000 : CACHE_MS
    if (hit && Date.now() - hit.at < maxAge) return hit.items
    await slot()
    try {
      const items = await new Promise((resolve) => {
        execFile(
          ytDlpPath,
          [
            '--user-agent',
            userAgent,
            '--flat-playlist',
            '--no-warnings',
            '--playlist-end',
            String(n),
            '-J',
            '--',
            url
          ],
          { maxBuffer: 1024 * 1024 * 32, timeout: 30000, windowsHide: true },
          (err, stdout) => {
            try {
              const j = JSON.parse(stdout)
              resolve((j?.entries || []).map(mapEntry).filter(Boolean))
            } catch {
              resolve([])
            }
          }
        )
      })
      cache.set(key, { at: Date.now(), items })
      return items
    } finally {
      release()
    }
  }
}

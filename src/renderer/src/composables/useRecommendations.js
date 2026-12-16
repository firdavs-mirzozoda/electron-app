import { reactive } from 'vue'
import { loadJSON, save } from '../lib/storage'
import {
  INTERESTS,
  cyr,
  getInterests,
  profile,
  tasteEventCount,
  trackDislike,
  words
} from '../lib/taste'

/* ------------------------------------------------------------------ *
 *  Recommendations, built on this computer from the taste profile.
 *
 *  1. Candidates from several places: YouTube's own mix for the videos the
 *     user watched most, the latest uploads of their favourite channels, and
 *     searches made from their searches, recognised songs and favourite videos.
 *  2. Every candidate is scored: how well its words match the profile, how much
 *     the user likes its channel, where it ranked in its source, whether several
 *     sources agree, its length and language against what the user watches,
 *     popularity, and a pinch of chance so the start screen is never the same.
 *  3. "For you" is picked for variety (MMR: a good score, but not like the ones
 *     already picked; at most two per channel); the other rows explain themselves.
 * ------------------------------------------------------------------ */

const CACHE_KEY = 'rec-cache'
const STALE_MS = 2 * 60 * 60 * 1000

const state = reactive({
  rows: [], // [{ id, title, items: [...] }]
  hero: null,
  loading: false,
  needsInterests: false,
  builtAt: 0
})

const cached = loadJSON(CACHE_KEY, null)
if (cached?.rows) Object.assign(state, { rows: cached.rows, hero: cached.hero, builtAt: cached.at })
let builtWithEvents = cached?.events ?? -1

// a title cleaned into a search query: no brackets, no "official video", first words only
function titleQuery(title) {
  return String(title || '')
    .replace(/[([{【].*?[)\]}】]/g, ' ')
    .replace(/\b(official|video|audio|lyrics?|clip|hd|4k|mv)\b/gi, ' ')
    .replace(/(официальн\S*|клип|премьера)/gi, ' ')
    .replace(/[|#•·].*$/, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 6)
    .join(' ')
}

const shuffle = (a) =>
  a
    .map((x) => [Math.random(), x])
    .sort((p, q) => p[0] - q[0])
    .map((p) => p[1])
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

// what to ask for: [{ req, group, label, reason, seedTitle? }]
function plan(p) {
  const out = []
  const seeds = p.seeds.filter((s) => s.vid && !p.dislikedIds.has(s.id))
  // YouTube's own mix for the strongest viewings (empty for most non-music videos:
  // then a search by the video's title stands in for it)
  for (const s of seeds.slice(0, 3)) {
    out.push({
      req: { kind: 'mix', id: s.vid, limit: 25 },
      group: 'because:' + s.id,
      label: `Потому что вы смотрели «${clip(s.title, 48)}»`,
      reason: 'Похоже на то, что вы смотрели',
      fallback: { kind: 'search', q: titleQuery(s.title), limit: 14 }
    })
  }
  // favourite channels: their latest uploads
  const chans = [...p.channels.entries()]
    .filter(([id, c]) => /^UC/.test(id) && c.w > 0.5 && !p.hiddenChannels.has(id))
    .sort((a, b) => b[1].w - a[1].w)
    .slice(0, 3)
  for (const [id, c] of chans) {
    out.push({
      req: { kind: 'channel', id, limit: 12 },
      channel: { id, name: c.name },
      group: 'channel:' + id,
      label: `Новое от ${c.name}`,
      reason: `Канал, который вы смотрите`
    })
  }
  // the user's own searches (the most recent and repeated ones weigh most)
  for (const q of p.queries.filter((x) => !x.interest).slice(0, 3)) {
    out.push({
      req: { kind: 'search', q: q.q, limit: 14 },
      group: 'mix',
      reason: `По вашему запросу «${clip(q.q, 30)}»`
    })
  }
  // recognised songs: more of those artists
  const artists = [...new Set(p.songs.map((s) => s.artist).filter(Boolean))].slice(0, 2)
  for (const a of artists) {
    out.push({
      req: { kind: 'search', q: a, limit: 12 },
      group: 'songs',
      label: 'Музыка для вас',
      reason: `Вы узнавали песню ${clip(a, 30)}`
    })
  }
  // "more like this" from favourite videos that had no mix, and further ones for discovery
  for (const s of seeds.slice(3, 6)) {
    out.push({
      req: { kind: 'search', q: titleQuery(s.title), limit: 12 },
      group: 'discover',
      reason: `Похоже на «${clip(s.title, 34)}»`
    })
  }
  // chosen interests (always some, so a new user gets a full screen too)
  const interests = getInterests()
  const pool = interests.length ? interests : p.seeds.length ? [] : ['music', 'movies', 'humor']
  for (const id of shuffle(pool).slice(0, seeds.length ? 2 : 4)) {
    const it = INTERESTS.find((x) => x.id === id)
    if (!it) continue
    const q = shuffle(it.q)[0]
    out.push({
      req: { kind: 'search', q, limit: 14 },
      group: seeds.length ? 'discover' : 'mix',
      reason: `Вам интересно: ${it.label.toLowerCase()}`
    })
  }
  return out
}

function score(c, p, maxWord) {
  const cw = words(c.title)
  let rel = 0
  let neg = 0
  for (const w of cw) {
    const v = p.words.get(w) || 0
    if (v > 0) rel += v
    else neg += v
  }
  const relN = Math.min(2, rel / (maxWord * Math.sqrt(cw.length + 1)) / 0.35)
  const negN = Math.max(-2, neg / (maxWord || 1))
  const chan = p.channels.get(c.channelId)?.w || p.channels.get('name:' + c.channel)?.w || 0
  const affinity = Math.tanh(chan / 2)
  // where it ranked in its source(s): the best one counts, agreeing sources add up
  let prior = 0
  for (const s of c.sources) {
    const top = 1 - s.rank / Math.max(1, s.total)
    const k = s.kind === 'mix' ? 0.7 : s.kind === 'channel' ? 0.45 : 0.4
    prior = Math.max(prior, k * top)
  }
  const agree = 0.25 * (new Set(c.sources.map((s) => s.group)).size - 1)
  const pop = c.views ? 0.25 * Math.min(1, Math.log10(c.views + 1) / 7) : 0.08
  let fit = 0
  if (p.durMedian && c.duration) {
    const r = Math.log(c.duration / p.durMedian)
    fit = 0.25 * Math.exp(-(r * r) / (2 * 1.1 * 1.1))
  }
  if (c.duration && c.duration < 75 && p.shortsShare < 0.2) fit -= 0.4
  const lang = p.seeds.length + p.queries.length ? -0.35 * Math.abs(cyr(c.title) - p.cyr) : 0
  return (
    1.0 * relN +
    0.6 * negN +
    0.9 * affinity +
    prior +
    agree +
    pop +
    fit +
    lang +
    Math.random() * 0.12
  )
}

// picks n for variety: each next one has a good score but is unlike the ones already in
function diverse(cands, n, perChannel = 2) {
  const picked = []
  const perCh = new Map()
  const pool = [...cands]
  const top = Math.max(...pool.map((c) => c.score), 1)
  while (picked.length < n && pool.length) {
    let best = -1
    let bestVal = -Infinity
    for (let i = 0; i < pool.length; i++) {
      const c = pool[i]
      if ((perCh.get(c.channelId || c.channel) || 0) >= perChannel) continue
      let sim = 0
      for (const q of picked) {
        const inter = c.w.filter((x) => q.w.includes(x)).length
        const jac = inter / Math.max(1, new Set([...c.w, ...q.w]).size)
        sim = Math.max(sim, jac + (c.channel && c.channel === q.channel ? 0.35 : 0))
      }
      const val = 0.72 * (c.score / top) - 0.28 * sim
      if (val > bestVal) {
        bestVal = val
        best = i
      }
    }
    if (best < 0) break
    const [c] = pool.splice(best, 1)
    picked.push(c)
    const k = c.channelId || c.channel
    perCh.set(k, (perCh.get(k) || 0) + 1)
  }
  return picked
}

const strip = ({ w, sources, ...item }) => item // eslint-disable-line no-unused-vars

async function build(fresh = false) {
  const p = profile()
  if (p.empty && !getInterests().length) {
    state.needsInterests = true
    state.rows = []
    state.hero = null
    return
  }
  state.needsInterests = false
  state.loading = true
  try {
    const jobs = plan(p)
    const results = await Promise.all(
      jobs.map(async (j) => {
        let items = await window.api.recFetch({ ...j.req, fresh }).catch(() => [])
        if (!items.length && j.fallback) {
          items = await window.api.recFetch({ ...j.fallback, fresh }).catch(() => [])
        }
        // a channel's upload list doesn't name the channel on each entry
        if (j.channel) {
          for (const it of items) {
            it.channel ||= j.channel.name
            it.channelId ||= j.channel.id
          }
        }
        return { job: j, items }
      })
    )

    // merge: one entry per video, remembering every source it came from
    const byVid = new Map()
    for (const { job, items } of results) {
      items.forEach((it, rank) => {
        const c = byVid.get(it.vid) || { ...it, sources: [], reason: job.reason }
        c.sources.push({
          kind: job.req.kind,
          group: job.group,
          rank,
          total: items.length,
          reason: job.reason
        })
        byVid.set(it.vid, c)
      })
    }
    const maxWord = Math.max(0.5, ...[...p.words.values()])
    const all = [...byVid.values()]
      .filter(
        (c) =>
          !p.seen.has(c.id) &&
          !p.dislikedIds.has(c.id) &&
          !p.hiddenChannels.has(c.channelId) &&
          c.title &&
          !/#shorts/i.test(c.title)
      )
      .map((c) => ({ ...c, w: words(c.title), score: score(c, p, maxWord) }))
      .sort((a, b) => b.score - a.score)

    const used = new Set()
    const take = (list, n, perChannel = 2) => {
      const out = diverse(
        list.filter((c) => !used.has(c.vid)),
        n,
        perChannel
      )
      out.forEach((c) => used.add(c.vid))
      return out.map(strip)
    }

    const rows = []
    const forYou = take(all, 18)
    const hero = forYou.shift() || null
    if (forYou.length) rows.push({ id: 'for-you', title: 'Для вас', items: forYou })

    // the explained rows, in plan order
    const groups = new Map()
    for (const j of jobs) {
      if (j.label && !groups.has(j.group)) groups.set(j.group, j.label)
    }
    for (const [group, title] of groups) {
      const list = all.filter((c) => c.sources.some((s) => s.group === group))
      const isChannel = group.startsWith('channel:')
      const items = isChannel
        ? list
            .filter((c) => !used.has(c.vid))
            .sort((a, b) => a.sources[0].rank - b.sources[0].rank)
            .slice(0, 12)
            .map((c) => (used.add(c.vid), strip(c)))
        : take(list, 14, 3)
      if (items.length >= 4) rows.push({ id: group, title, items })
    }
    const discover = take(
      all.filter((c) => c.sources.some((s) => s.group === 'discover')),
      14
    )
    if (discover.length >= 4) rows.push({ id: 'discover', title: 'Открой новое', items: discover })

    state.rows = rows
    state.hero = hero
    state.builtAt = Date.now()
    builtWithEvents = tasteEventCount()
    save(CACHE_KEY, { at: state.builtAt, rows, hero, events: builtWithEvents })
  } finally {
    state.loading = false
  }
}

// Rebuild when the screen is old or the taste has moved since.
function refreshIfNeeded() {
  if (state.loading) return
  const moved = Math.abs(tasteEventCount() - builtWithEvents) >= 3
  if (!state.rows.length || moved || Date.now() - state.builtAt > STALE_MS) build()
}

// "not interested" (or the whole channel): out of every row at once, and the taste learns
function dismiss(item, wholeChannel = false) {
  trackDislike(item, wholeChannel)
  const gone = (c) =>
    c.vid === item.vid || (wholeChannel && c.channelId && c.channelId === item.channelId)
  state.rows = state.rows
    .map((r) => ({ ...r, items: r.items.filter((c) => !gone(c)) }))
    .filter((r) => r.items.length)
  if (state.hero && gone(state.hero)) {
    const fy = state.rows.find((r) => r.id === 'for-you')
    state.hero = fy?.items.shift() || null
  }
  save(CACHE_KEY, {
    at: state.builtAt,
    rows: state.rows,
    hero: state.hero,
    events: builtWithEvents
  })
}

export function useRecommendations() {
  return { state, build, refreshIfNeeded, dismiss }
}

import { loadJSON, save } from './storage'

/* ------------------------------------------------------------------ *
 *  The user's taste, learned on this computer only (nothing is sent anywhere).
 *
 *  Every signal is an event with a weight: a video watched to the end is a strong
 *  "yes", one closed after a few seconds a mild "no", a search or a recognised
 *  song a hint, "not interested" a clear "no". Old events fade (half-life two
 *  weeks), so the profile follows what the user likes now.
 * ------------------------------------------------------------------ */

const KEY = 'taste-events'
const INTERESTS_KEY = 'taste-interests'
const MAX_EVENTS = 500
const HALF_LIFE_DAYS = 14

let events = loadJSON(KEY, [])
if (!Array.isArray(events)) events = []
const listeners = new Set()
let saveTimer = 0

function changed() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => save(KEY, events.slice(-MAX_EVENTS)), 400)
  for (const l of listeners) l()
}
export const onTasteChange = (cb) => (listeners.add(cb), () => listeners.delete(cb))

/* ---------- words ---------- */

const STOP = new Set(
  // Russian
  (
    'и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему теперь когда даже ну вдруг ли если уже или ни быть был него до вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо ней для мы тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот того потому этого какой совсем ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем всех никогда можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая много разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между это эта эти весь очень новый новая новые новое самый самые лучшие ' +
    // English
    'the a an and or of to in on for with at by from is are was were be been it its this that these those you your we our they their i me my he she his her not no yes so as but if then than too very just all any can will new best top how what why who when official video videos audio lyric lyrics music clip full hd 4k 1080p 720p ft feat featuring live version remix mv tv episode part vs ' +
    // the noise of video titles
    'клип официальный официальное видео аудио премьера песня песни серия выпуск часть фильм сериал смотреть онлайн бесплатно полный полностью'
  ).split(/\s+/)
)

// lower case words of letters/digits, stop words out, long words cut to a stem
// (a cheap stemmer: "фильмы", "фильмов" -> "фильм"; "gaming", "games" -> "gami", "game")
export function words(text) {
  const out = []
  for (const raw of String(text || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 3 || STOP.has(raw) || /^\d+$/.test(raw)) continue
    out.push(raw.length > 6 ? raw.slice(0, 6) : raw)
  }
  return [...new Set(out)]
}

const cyr = (s) => {
  const letters = String(s || '').match(/\p{L}/gu) || []
  if (!letters.length) return 0.5
  return letters.filter((c) => /[а-яё]/i.test(c)).length / letters.length
}

const ytId = (url) => /(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/.exec(String(url || ''))?.[1] || ''

/* ---------- recording signals ---------- */

function push(e) {
  events.push({ at: Date.now(), ...e })
  if (events.length > MAX_EVENTS * 1.2) events = events.slice(-MAX_EVENTS)
  changed()
}

// How much a viewing says: to the end = strong yes; most of it = yes; a bit = mild yes;
// closed within seconds = mild no.
function engagement(time, duration) {
  if (!duration) return time > 120 ? 0.6 : 0.2
  const f = time / duration
  if (f >= 0.85 || duration - time < 30) return 1
  if (f >= 0.5) return 0.8
  if (f >= 0.2 || time > 300) return 0.5
  if (time < 20 || (f < 0.1 && time < 45)) return -0.35
  return 0.2
}

// Called while a video plays (and when it closes). One event per video, updated in place.
export function trackWatch(item, meta, time, duration) {
  if (!item?.id || item.tv) return
  const w = engagement(time, duration)
  const ex = events.find((e) => e.type === 'watch' && e.id === item.id)
  const text = [item.title, ...(meta?.tags || []).slice(0, 12), ...(meta?.categories || [])].join(
    ' '
  )
  if (ex) {
    if (time <= (ex.time || 0) && ex.w >= w) return
    Object.assign(ex, { w: Math.max(ex.w, w), time: Math.max(ex.time || 0, time), at: Date.now() })
    if (meta?.channelId && !ex.channelId)
      Object.assign(ex, { channel: meta.channel, channelId: meta.channelId })
    changed()
    return
  }
  push({
    type: 'watch',
    id: item.id,
    vid: ytId(item.id),
    title: item.title || '',
    img: item.img || '',
    siteId: item.siteId || '',
    words: words(text),
    channel: meta?.channel || item.channel || '',
    channelId: meta?.channelId || item.channelId || '',
    duration: duration || meta?.duration || 0,
    time,
    w
  })
}

export function trackSearch(q) {
  const ws = words(q)
  if (ws.length) push({ type: 'search', q: String(q).trim().slice(0, 100), words: ws, w: 0.5 })
}

export function trackLater(item) {
  if (!item?.id) return
  push({ type: 'later', id: item.id, title: item.title || '', words: words(item.title), w: 0.6 })
}

export function trackSong(track) {
  const q = [track?.artist, track?.title].filter(Boolean).join(' ')
  if (q) push({ type: 'song', q, artist: track.artist || '', words: words(q), w: 0.7 })
}

// "not interested": the video's words count against, and it is never shown again;
// with `channel` its whole channel is hidden
export function trackDislike(item, wholeChannel = false) {
  push({
    type: 'dislike',
    id: item.id,
    words: words(item.title),
    channel: item.channel || '',
    channelId: wholeChannel ? item.channelId || '' : '',
    w: -1
  })
}

/* ---------- interests chosen on the first start ---------- */

export const INTERESTS = [
  { id: 'music', label: 'Музыка', q: ['новые песни 2026', 'music hits 2026', 'live performance'] },
  {
    id: 'movies',
    label: 'Кино и сериалы',
    q: ['трейлер фильма 2026', 'обзор фильма', 'movie trailer']
  },
  { id: 'games', label: 'Игры', q: ['обзор игры', 'gameplay walkthrough', 'игровые новости'] },
  { id: 'tech', label: 'Технологии', q: ['обзор смартфона', 'tech review', 'как работает'] },
  { id: 'science', label: 'Наука', q: ['научпоп', 'космос документальный', 'science explained'] },
  { id: 'humor', label: 'Юмор', q: ['стендап', 'смешные моменты', 'comedy sketch'] },
  { id: 'sport', label: 'Спорт', q: ['футбол лучшие моменты', 'бокс бой', 'highlights'] },
  { id: 'cooking', label: 'Кулинария', q: ['простой рецепт', 'готовим дома', 'street food'] },
  { id: 'travel', label: 'Путешествия', q: ['путешествие влог', 'travel vlog', 'красивые места'] },
  { id: 'cars', label: 'Авто', q: ['тест драйв', 'обзор авто', 'car review'] },
  { id: 'kids', label: 'Мультфильмы', q: ['мультфильм', 'cartoon', 'анимация короткометражка'] },
  {
    id: 'learn',
    label: 'Обучение',
    q: ['урок для начинающих', 'programming tutorial', 'английский язык']
  },
  { id: 'news', label: 'Новости', q: ['новости сегодня', 'аналитика', 'world news'] },
  { id: 'fitness', label: 'Спорт дома', q: ['тренировка дома', 'йога для начинающих', 'workout'] }
]

export const getInterests = () => loadJSON(INTERESTS_KEY, [])
export function setInterests(ids) {
  save(INTERESTS_KEY, ids)
  for (const id of ids) {
    const it = INTERESTS.find((x) => x.id === id)
    if (it)
      push({ type: 'interest', interest: id, q: it.q[0], words: words(it.q.join(' ')), w: 0.6 })
  }
}

/* ---------- the profile ---------- */

const decay = (at) => Math.pow(0.5, (Date.now() - at) / (HALF_LIFE_DAYS * 86400000))

// { words: Map, channels: Map(id -> {name, w}), seeds: watch events by strength,
//   queries: [{q, w}], songs, dislikedIds, hiddenChannels, seen, durMedian, cyr, empty }
export function profile() {
  const wordsW = new Map()
  const channels = new Map()
  const queries = new Map()
  const dislikedIds = new Set()
  const hiddenChannels = new Set()
  const seen = new Set()
  const seeds = []
  const songs = []
  const durs = []
  let cyrSum = 0
  let cyrN = 0

  for (const e of events) {
    const d = decay(e.at)
    const w = e.w * d
    for (const word of e.words || []) wordsW.set(word, (wordsW.get(word) || 0) + w)
    if (e.type === 'watch') {
      seen.add(e.id)
      if (e.channelId) {
        const c = channels.get(e.channelId) || { name: e.channel, w: 0, n: 0 }
        c.w += w
        c.n++
        channels.set(e.channelId, c)
      }
      if (e.w > 0) {
        seeds.push({ ...e, strength: w })
        if (e.duration) durs.push(e.duration)
        cyrSum += cyr(e.title)
        cyrN++
      }
    } else if (e.type === 'search' || e.type === 'interest') {
      const k = e.q.toLowerCase()
      queries.set(k, { q: e.q, w: (queries.get(k)?.w || 0) + w, interest: e.type === 'interest' })
      cyrSum += cyr(e.q)
      cyrN++
    } else if (e.type === 'song') {
      songs.push({ q: e.q, artist: e.artist, w })
    } else if (e.type === 'dislike') {
      dislikedIds.add(e.id)
      if (e.channelId) hiddenChannels.add(e.channelId)
      if (e.channelId || e.channel) {
        const id = e.channelId || 'name:' + e.channel
        const c = channels.get(id) || { name: e.channel, w: 0, n: 0 }
        c.w -= e.channelId ? 5 : 0.6
        channels.set(id, c)
      }
    }
  }
  durs.sort((a, b) => a - b)
  return {
    words: wordsW,
    channels,
    queries: [...queries.values()].sort((a, b) => b.w - a.w),
    seeds: seeds.sort((a, b) => b.strength - a.strength),
    songs: songs.sort((a, b) => b.w - a.w),
    dislikedIds,
    hiddenChannels,
    seen,
    durMedian: durs.length ? durs[Math.floor(durs.length / 2)] : 0,
    shortsShare: durs.length ? durs.filter((d) => d < 75).length / durs.length : 0,
    cyr: cyrN ? cyrSum / cyrN : 0.5,
    empty: !events.some((e) => e.w > 0)
  }
}

export const tasteEventCount = () => events.length
export { ytId, cyr }

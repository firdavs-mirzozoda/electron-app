import { computed, reactive, ref, watch } from 'vue'
import { loadJSON, loadString, save } from '../lib/storage'

// Live TV: every channel of every country (loaded by the main process), the
// current filters and the favourites. One shared state, like the other composables.

const FAV_KEY = 'tvFavorites'

const channels = ref([])
const status = ref('idle') // 'idle' | 'loading' | 'ready' | 'error'
const error = ref('')

const country = ref('all') // country name or 'all'
const category = ref('all') // category name, 'all' or 'fav'
const query = ref('')

// The user's own M3U playlists: [{ id, name, url }]. Their channels are fetched when a
// playlist is opened and live in playlistData[id] = { status, channels, error }.
const PLAYLISTS_KEY = 'tvPlaylists'
const storedPlaylists = loadJSON(PLAYLISTS_KEY, [])
const playlists = ref(Array.isArray(storedPlaylists) ? storedPlaylists.filter((p) => p?.url) : [])
const playlistData = reactive({})
const PL_PREFIX = 'pl:'

const stored = loadJSON(FAV_KEY, [])
const favorites = ref(new Set(Array.isArray(stored) ? stored : []))

// In the order they are offered; anything else a channel carries is ignored.
export const CATEGORIES = [
  ['News', 'Новости'],
  ['Sports', 'Спорт'],
  ['Movies', 'Кино'],
  ['Series', 'Сериалы'],
  ['Music', 'Музыка'],
  ['Kids', 'Детям'],
  ['Animation', 'Мультфильмы'],
  ['Entertainment', 'Развлечения'],
  ['Documentary', 'Документальные'],
  ['Comedy', 'Комедия'],
  ['Education', 'Образование'],
  ['Science', 'Наука'],
  ['Travel', 'Путешествия'],
  ['Culture', 'Культура'],
  ['Lifestyle', 'Стиль жизни'],
  ['Cooking', 'Кулинария'],
  ['Religious', 'Религия'],
  ['Weather', 'Погода'],
  ['Business', 'Бизнес'],
  ['General', 'Общие']
]
const CATEGORY_NAMES = Object.fromEntries(CATEGORIES)

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(['ru'], { type: 'region' })
  } catch {
    return null
  }
})()

// iptv-org writes "uk" for the United Kingdom, ISO says "gb"
const isoCode = (code) => (code === 'uk' ? 'gb' : code)

// A country is known by the English name of its playlist group ("Germany"), not by the
// ids of its channels (Austrian and Swiss channels are full of ".de"). The name is turned
// into a region code through the browser's own English region names, plus a few
// spellings iptv-org uses that differ from them.
const NAME_ALIASES = {
  turkey: 'tr',
  'czech republic': 'cz',
  'ivory coast': 'ci',
  macedonia: 'mk',
  'north macedonia': 'mk',
  'republic of the congo': 'cg',
  congo: 'cg',
  'democratic republic of the congo': 'cd',
  'dr congo': 'cd',
  swaziland: 'sz',
  'cape verde': 'cv',
  'east timor': 'tl',
  palestine: 'ps',
  'vatican city': 'va',
  'south korea': 'kr',
  'north korea': 'kp',
  kosovo: 'xk'
}

let nameToCode = null
function codeOfName(name) {
  if (!nameToCode) {
    nameToCode = new Map(Object.entries(NAME_ALIASES))
    try {
      const en = new Intl.DisplayNames(['en'], { type: 'region' })
      const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
      for (const a of A) {
        for (const b of A) {
          const code = a + b
          const label = en.of(code)
          if (label && label !== code && !nameToCode.has(label.toLowerCase())) {
            nameToCode.set(label.toLowerCase(), code.toLowerCase())
          }
        }
      }
    } catch {
      // no Intl region names: only the aliases above
    }
  }
  return nameToCode.get(String(name).toLowerCase()) || ''
}

function countryLabel(name, code) {
  if (/^international$/i.test(name)) return 'Международные'
  if (/^undefined$/i.test(name)) return 'Без страны'
  if (code && regionNames) {
    try {
      const label = regionNames.of(isoCode(code).toUpperCase())
      if (label && label.toUpperCase() !== code.toUpperCase()) return label
    } catch {
      // not a region code: the English name stays
    }
  }
  return name
}

export function flagUrl(code) {
  return code ? `https://flagcdn.com/w80/${isoCode(code)}.png` : ''
}

export const categoryLabel = (name) => CATEGORY_NAMES[name] || name

async function load(force = false) {
  if (status.value === 'loading' || (status.value === 'ready' && !force)) return
  status.value = 'loading'
  error.value = ''
  try {
    channels.value = await window.api.tvChannels()
    status.value = 'ready'
  } catch (e) {
    error.value = String(e?.message || e)
    status.value = 'error'
  }
}

// The first list has no categories yet; the main process says when they are ready.
window.api.onTvUpdated(async () => {
  try {
    channels.value = await window.api.tvChannels()
  } catch {
    // the list on screen stays
  }
})

async function loadPlaylist(id, force = false) {
  const entry = playlists.value.find((p) => p.id === id)
  if (!entry) return
  const data = playlistData[id]
  if (data && (data.status === 'loading' || (data.status === 'ready' && !force))) return
  playlistData[id] = { status: 'loading', channels: [], error: '' }
  try {
    playlistData[id] = {
      status: 'ready',
      channels: await window.api.tvPlaylist(entry.url),
      error: ''
    }
  } catch (e) {
    playlistData[id] = { status: 'error', channels: [], error: String(e?.message || e) }
  }
}

// Returns an error text, or '' when the playlist was added.
function addPlaylist(url, name) {
  const link = String(url || '').trim()
  if (!/^https?:\/\/\S+$/i.test(link))
    return 'Нужна ссылка, которая начинается с http:// или https://'
  if (playlists.value.some((p) => p.url === link)) return 'Этот плейлист уже добавлен'
  let label = String(name || '').trim()
  if (!label) {
    try {
      label = new URL(link).hostname
    } catch {
      label = 'Плейлист'
    }
  }
  const id = 'p' + Date.now().toString(36)
  playlists.value = [...playlists.value, { id, name: label, url: link }]
  save(PLAYLISTS_KEY, playlists.value)
  return ''
}

function removePlaylist(id) {
  playlists.value = playlists.value.filter((p) => p.id !== id)
  save(PLAYLISTS_KEY, playlists.value)
  delete playlistData[id]
  if (country.value === PL_PREFIX + id) reset()
}

function pickPlaylist(id) {
  country.value = PL_PREFIX + id
  category.value = 'all'
  loadPlaylist(id)
}

const playlistOf = (countryValue) =>
  countryValue.startsWith(PL_PREFIX)
    ? playlists.value.find((p) => p.id === countryValue.slice(PL_PREFIX.length)) || null
    : null

// [{ name, code, label, count }] sorted by the Russian name, "International" first
const countries = computed(() => {
  const map = new Map()
  for (const ch of channels.value) {
    const c = map.get(ch.country) || {
      name: ch.country,
      // the guess from the channel ids is only the last resort
      code: codeOfName(ch.country) || ch.code,
      count: 0
    }
    c.count++
    map.set(ch.country, c)
  }
  const list = [...map.values()].map((c) => ({ ...c, label: countryLabel(c.name, c.code) }))
  const first = (c) => (/^international$/i.test(c.name) ? 0 : /^undefined$/i.test(c.name) ? 2 : 1)
  return list.sort((a, b) => first(a) - first(b) || a.label.localeCompare(b.label, 'ru'))
})

const countryByName = computed(() => new Map(countries.value.map((c) => [c.name, c])))

// the channels of the chosen country (before category / search), for the counters
const inCountry = computed(() => {
  const pl = playlistOf(country.value)
  if (pl) return playlistData[pl.id]?.channels || []
  return country.value === 'all'
    ? channels.value
    : channels.value.filter((ch) => ch.country === country.value)
})

// categories that actually exist in the chosen country, with how many channels each
const categories = computed(() => {
  const counts = new Map()
  for (const ch of inCountry.value) {
    for (const cat of ch.categories) counts.set(cat, (counts.get(cat) || 0) + 1)
  }
  // a playlist has its own groups, named however its author wanted
  if (playlistOf(country.value)) {
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 30)
      .map(([id, count]) => ({ id, label: id, count }))
  }
  return CATEGORIES.filter(([id]) => counts.has(id)).map(([id, label]) => ({
    id,
    label,
    count: counts.get(id)
  }))
})

// What the filters match, before hiding the channels that do not answer.
const matched = computed(() => {
  const q = query.value.trim().toLowerCase()
  return inCountry.value.filter((ch) => {
    if (category.value === 'fav') {
      if (!favorites.value.has(ch.id)) return false
    } else if (category.value !== 'all' && !ch.categories.includes(category.value)) {
      return false
    }
    return !q || ch.name.toLowerCase().includes(q)
  })
})

/* ------------------------------------------------------------------ *
 *  Which channels work right now. The channels on screen are checked in the
 *  background (the main process asks each for its playlist); a channel that the
 *  player could not start is marked too. By default the dead ones are hidden.
 * ------------------------------------------------------------------ */
const health = reactive({}) // channel id -> 'ok' | 'dead' | 'slow' (did not answer in time)
const onlyWorking = ref(loadString('tvOnlyWorking', '1') !== '0')
watch(onlyWorking, (v) => save('tvOnlyWorking', v ? '1' : '0'))
const checking = ref(false)

// a few at a time: many checks at once would choke a slow connection by themselves
const BATCH = 12 // checks running at once
const PROBE_LIMIT = 600 // a search over every country can match thousands
let probeRun = 0

async function probe(items) {
  const run = ++probeRun
  const todo = items.filter((ch) => health[ch.id] === undefined).slice(0, PROBE_LIMIT)
  if (!todo.length) return
  checking.value = true
  // a queue, not batches: a slow channel holds up only its own place
  let next = 0
  const worker = async () => {
    while (run === probeRun && next < todo.length) {
      const ch = todo[next++]
      if (health[ch.id] !== undefined) continue
      try {
        const [verdict] = await window.api.tvProbe([
          { url: ch.url, referrer: ch.referrer, userAgent: ch.userAgent }
        ])
        if (health[ch.id] === undefined) health[ch.id] = verdict || 'slow'
      } catch (e) {
        console.warn('tv probe failed:', e)
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: BATCH }, worker))
  } finally {
    if (run === probeRun) checking.value = false
  }
}

// what the player found out beats the check
function markHealth(id, ok) {
  health[id] = ok ? 'ok' : 'dead'
}

// only the channels known to be dead are hidden; slow and unchecked ones stay
const list = computed(() =>
  onlyWorking.value ? matched.value.filter((ch) => health[ch.id] !== 'dead') : matched.value
)

// "works 87 of 524, 300 checked" for the toolbar
const healthStats = computed(() => {
  let ok = 0
  let dead = 0
  let checked = 0
  for (const ch of matched.value) {
    if (health[ch.id] === undefined) continue
    checked++
    if (health[ch.id] === 'ok') ok++
    else if (health[ch.id] === 'dead') dead++
  }
  return { ok, dead, slow: checked - ok - dead, checked, total: matched.value.length }
})

// With nothing chosen the start page is the list of countries, not 13 000 channels.
const showCountries = computed(
  () => country.value === 'all' && category.value === 'all' && !query.value.trim()
)

// check whatever list is on screen (a short pause first, while the user is typing)
let probeTimer = 0
watch(
  matched,
  (items) => {
    clearTimeout(probeTimer)
    if (showCountries.value) return
    probeTimer = setTimeout(() => probe(items), 400)
  },
  { immediate: true }
)

// Only the first part of a long list is drawn; scrolling to the end draws more.
const PAGE = 72
const limit = ref(PAGE)
const visible = computed(() => list.value.slice(0, limit.value))
const hasMore = computed(() => limit.value < list.value.length)
function showMore() {
  if (hasMore.value) limit.value += PAGE
}
watch([country, category, query], () => {
  limit.value = PAGE
})

function isFavorite(id) {
  return favorites.value.has(id)
}

function toggleFavorite(id) {
  const next = new Set(favorites.value)
  if (!next.delete(id)) next.add(id)
  favorites.value = next
  save(FAV_KEY, [...next])
}

const favoriteCount = computed(() => favorites.value.size)

function pickCountry(name) {
  country.value = name
  category.value = 'all'
}

function reset() {
  country.value = 'all'
  category.value = 'all'
  query.value = ''
}

export function useTv() {
  return {
    channels,
    status,
    error,
    country,
    category,
    query,
    countries,
    countryByName,
    categories,
    list,
    matched,
    health,
    healthStats,
    checking,
    onlyWorking,
    markHealth,
    visible,
    hasMore,
    showCountries,
    favoriteCount,
    playlists,
    playlistData,
    load,
    loadPlaylist,
    addPlaylist,
    removePlaylist,
    pickPlaylist,
    playlistOf,
    showMore,
    isFavorite,
    toggleFavorite,
    pickCountry,
    reset
  }
}

<script setup>
import { computed, onMounted, reactive, ref, shallowRef, watch, watchEffect } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import {
  mdiArrowExpandAll,
  mdiHistory,
  mdiLoading,
  mdiMicrophone,
  mdiMovieSearchOutline,
  mdiPictureInPictureBottomRight,
  mdiStop
} from '@mdi/js'
import DownloadProgress from './DownloadProgress.vue'
import SaveJobs from './SaveJobs.vue'
import LibraryRow from './LibraryRow.vue'
import RecSection from './RecSection.vue'
import MovieFinder from './MovieFinder.vue'
import SongFinder from './SongFinder.vue'
import NavBar from './NavBar.vue'
import SiteSettings from './SiteSettings.vue'
import TvView from './TvView.vue'
import VideoGrid from './VideoGrid.vue'
import VideoPlayer from './VideoPlayer.vue'
import { useDownloads } from '../../composables/useDownloads'
import { useLibrary } from '../../composables/useLibrary'
import { useRecordings } from '../../composables/useRecordings'
import { useSearchHistory } from '../../composables/useSearchHistory'
import { useShazam } from '../../composables/useShazam'
import { useRecommendations } from '../../composables/useRecommendations'
import { trackSearch, trackSong, trackWatch } from '../../lib/taste'
import { useSites } from '../../composables/useSites'
import { useTv } from '../../composables/useTv'
import { fmtTime } from '../../lib/format'
import { loadString, save } from '../../lib/storage'
import { scrapeSite } from '../../lib/scrape'

const { activeSite, activeSiteId, sites } = useSites()
const lib = useLibrary()
const recs = useRecommendations()
const { recordings, stop: stopRec, forget: forgetRec } = useRecordings()
const { history, addToHistory } = useSearchHistory()
const { pending, download } = useDownloads()
const tv = useTv()

// The theme lives on <html> so the player, dialogs and toasts follow it as well.
const dark = ref(loadString('theme', 'dark') !== 'light')
watchEffect(() => {
  document.documentElement.dataset.theme = dark.value ? 'dark' : 'light'
  save('theme', dark.value ? 'dark' : 'light')
})

// 'video': search the sources. 'tv': live channels of every country.
const mode = ref(loadString('mode', 'video') === 'tv' ? 'tv' : 'video')
watch(mode, (m) => save('mode', m))

const showSettings = ref(false)

// "What film is this?": the dialog, and whether it should take the player's frame at once
const movie = reactive({ open: false, auto: false })
// "which song is in this video" by a link
const songOpen = ref(false)
function openMovie(auto = false) {
  movie.auto = auto
  movie.open = true
}

function searchFilm(text) {
  movie.open = false
  songOpen.value = false
  mode.value = 'video'
  query.value = text
  search(text)
}
const searching = ref(false) // a search is running: skeleton cards
const loading = ref(false) // a video is being opened: blocking overlay
const loadingItem = ref(null) // what is being opened (its cover and title on the overlay)
let openSeq = 0 // a newer open (or Cancel) makes an older answer stale

// hidden <webview> that loads a site's search page for DOM scraping
const scraperEl = ref(null)

/* ------------------------------------------------------------------ *
 *  Search
 * ------------------------------------------------------------------ */
const query = ref('')
const lastQuery = ref('')
const videos = ref([])
const loadingMore = ref(false)

// one search box serves both modes: the video search and the channel filter
const navQuery = computed({
  get: () => (mode.value === 'tv' ? tv.query.value : query.value),
  set: (v) => {
    if (mode.value === 'tv') tv.query.value = v
    else query.value = v
  }
})

function onNavSearch(text) {
  if (mode.value === 'video') search(text)
}

async function search(text) {
  const q = text.trim()
  if (!q) return
  addToHistory(q)
  trackSearch(q)
  lastQuery.value = q
  closePlayer()
  videos.value = []
  searching.value = true
  try {
    videos.value = await scrapeSite(scraperEl.value, activeSite.value, q)
    if (!videos.value.length) {
      alert('Ничего не найдено. Проверь селекторы сайта в настройках.')
    }
  } catch (err) {
    console.error('search failed:', err)
    videos.value = []
    alert('Поиск не удался: ' + (err?.message || err))
  } finally {
    searching.value = false
  }
}

function searchFromHistory(text) {
  query.value = text
  search(text)
}

// the last few searches, newest first, for the start screen
const recent = computed(() => [...history.value].reverse().slice(0, 8))

// infinite scroll: near the bottom, ask the site for the next page of results
async function onScroll(e) {
  const el = e.target
  if (el.scrollTop + el.clientHeight < el.scrollHeight - 60) return
  if (mode.value === 'tv') {
    tv.showMore()
    return
  }
  if (searching.value || loading.value || loadingMore.value) return
  if (!videos.value.length || !lastQuery.value) return
  loadingMore.value = true
  try {
    const more = await scrapeSite(scraperEl.value, activeSite.value, lastQuery.value, {
      append: true
    })
    for (const m of more) {
      if (!videos.value.some((v) => v.id === m.id)) videos.value.push(m)
    }
  } catch (err) {
    console.error('scroll load failed:', err)
  } finally {
    loadingMore.value = false
  }
}

function testSearch(site) {
  return scrapeSite(scraperEl.value, site, query.value.trim() || 'test')
}

const {
  state: shazamState,
  toast: shazamToast,
  toggle: toggleShazam
} = useShazam(async (track) => {
  trackSong(track)
  // start the search right away so the found track's video comes up
  mode.value = 'video'
  query.value = [track.artist, track.title].filter(Boolean).join(' ')
  await search(query.value)
})

/* ------------------------------------------------------------------ *
 *  Player
 * ------------------------------------------------------------------ */
const playerRef = ref(null)
// the open video: { item: search result, source: streams for VideoPlayer }
const current = ref(null)
const playback = reactive({ playing: false, time: 0, duration: 0 })

let progressSavedAt = 0
function rememberProgress(force = false) {
  const cur = current.value
  if (!cur || cur.item.tv || (!force && Date.now() - progressSavedAt < 5000)) return
  progressSavedAt = Date.now()
  lib.saveProgress(cur.item, siteIdOf(cur.item), playback.time, playback.duration)
  // the taste learns how much of it was watched
  trackWatch(
    { ...cur.item, siteId: siteIdOf(cur.item) },
    cur.source.meta,
    playback.time,
    playback.duration
  )
}

function closePlayer() {
  rememberProgress(true)
  if (current.value?.item.tv) window.api.tvSession(null)
  current.value = null
  playback.playing = false
  playback.time = 0
  playback.duration = 0
}

// the source a video came from (a saved one remembers it), for its yt-dlp format
const siteOf = (item) => sites.value.find((s) => s.id === item?.siteId) || activeSite.value
const siteIdOf = (item) => item?.siteId || activeSiteId.value

function cancelOpen() {
  openSeq++
  loading.value = false
}

async function openVideo(item) {
  if (!item || !item.id) return
  closePlayer()
  const seq = ++openSeq
  loadingItem.value = item
  loading.value = true
  let source
  try {
    source = await window.api.play(item.id, siteOf(item)?.ytdlpFormat)
  } catch (e) {
    source = {
      success: false,
      error: 'Не удалось получить видео',
      detailing: String(e?.message || e)
    }
  }
  if (seq !== openSeq) return // cancelled, or another video was opened meanwhile
  loading.value = false

  if (!source || !source.success || !(source.master || source.video)) {
    alert(source?.detailing || source?.error || 'Видео недоступно для воспроизведения')
    return
  }

  // An HLS master carries every quality → hls.js plays it and the quality
  // menu switches seamlessly. Otherwise: the selected URLs + progressive ladder.
  const video = source.master || source.video
  console.info('[stream]', source.master ? 'HLS' : 'progressive', video)
  // a link sent from the phone has no title of its own until yt-dlp gives one
  const title = item.title && item.title !== item.id ? item.title : source.title || item.id
  current.value = {
    item: { ...item, title, siteId: siteIdOf(item) },
    source: {
      title,
      poster: item.img || '',
      meta: source.meta || null,
      subtitles: source.subtitles || [],
      // where it was left off last time
      startAt: lib.progressOf(item.id)?.time || 0,
      video,
      audio: source.master ? '' : source.audio || '',
      ladder: source.master ? [] : source.ladder || [],
      ladderAudio: source.ladderAudio || ''
    }
  }
}

// A live channel: the stream is played as it is (no yt-dlp), with the headers it asks for.
async function openChannel(ch) {
  closePlayer()
  await window.api.tvSession({ referrer: ch.referrer, userAgent: ch.userAgent })
  current.value = {
    item: { ...ch, tv: true },
    source: {
      title: ch.name,
      video: ch.url,
      audio: '',
      ladder: [],
      ladderAudio: '',
      live: true,
      poster: ch.logo || '',
      referrer: ch.referrer || '',
      userAgent: ch.userAgent || '',
      // where to look for "now / next": the playlist's guide or the country's
      epg: { url: ch.epgUrl || '', code: ch.code || '', tvgId: ch.tvgId || '', name: ch.name }
    }
  }
}

function selectVideo(item) {
  if (current.value?.item.id === item.id) playerRef.value?.togglePlay()
  else openVideo(item)
}

function selectChannel(ch) {
  if (current.value?.item.id === ch.id) playerRef.value?.togglePlay()
  else openChannel(ch)
}

function playRelative(step) {
  // channels: previous / next in the list that is on screen
  if (current.value?.item.tv) {
    const list = tv.list.value
    const at = list.findIndex((c) => c.id === current.value.item.id)
    const target = at > -1 ? list[at + step] : null
    if (target) openChannel(target)
    return
  }
  const i = videos.value.findIndex((v) => v.id === current.value?.item.id)
  const target = i > -1 ? videos.value[i + step] : null
  if (target) openVideo(target)
}

function onProgress(time, duration) {
  playback.time = time
  playback.duration = duration
  rememberProgress()
}

// "next": the queue first, then the next result (or channel)
function playNext() {
  const queued = current.value?.item.tv ? null : lib.dequeue()
  if (queued) openVideo(queued)
  else playRelative(1)
}

/* ------------------------------------------------------------------ *
 *  The floating window: the video moves into it and continues there;
 *  "back" (or closing it) brings the moment back here.
 * ------------------------------------------------------------------ */
const floating = shallowRef(null) // { item, source } playing in the floating window

async function floatPlayer(time) {
  const cur = current.value
  if (!cur) return
  rememberProgress(true)
  floating.value = cur
  // the TV session stays: the floating window plays the same channel with the same headers
  current.value = null
  playback.playing = false
  await window.api.pipOpen({
    source: JSON.parse(JSON.stringify({ ...cur.source, startAt: cur.source.live ? 0 : time }))
  })
}

function onPipClosed({ time, back }) {
  const f = floating.value
  floating.value = null
  if (!f) return
  if (back) {
    current.value = { item: f.item, source: { ...f.source, startAt: f.source.live ? 0 : time } }
  } else if (f.item.tv) {
    window.api.tvSession(null)
  }
}

/* ------------------------------------------------------------------ *
 *  The phone remote (Settings -> "Связь с телефоном")
 * ------------------------------------------------------------------ */
function onRemoteCommand({ cmd, url, item, by }) {
  const player = playerRef.value
  if (cmd === 'toggle') player?.togglePlay()
  else if (cmd === 'seek') player?.seekBy(by)
  else if (cmd === 'next') playNext()
  else if (cmd === 'prev') playRelative(-1)
  else if (cmd === 'vol-up') player?.setVolume(player.volume() + 0.1)
  else if (cmd === 'vol-down') player?.setVolume(player.volume() - 0.1)
  else if (cmd === 'open' && url) {
    mode.value = 'video'
    openVideo(item?.id === url ? item : { id: url, title: '', img: '' })
  }
}
// what plays now, for the remote; the clock is sent at most once a second
let remoteClockAt = 0
let remoteKey = ''
watchEffect(() => {
  const cur = current.value
  const time = Math.floor(playback.time)
  const key = `${cur?.item.id}|${playback.playing}`
  if (key === remoteKey && Date.now() - remoteClockAt < 1000) return
  remoteKey = key
  remoteClockAt = Date.now()
  window.api.remoteState({
    title: cur?.source.title || '',
    img: cur?.item.img || cur?.source.poster || '',
    // a video's page (a TV stream would not open in a phone's browser)
    link: cur && !cur.item.tv && /^https?:/.test(cur.item.id) ? cur.item.id : '',
    playing: playback.playing,
    live: !!cur?.item.tv,
    time,
    duration: Math.floor(playback.duration || 0)
  })
})
// the lists the remote can pick a video from
const remoteItem = (it) => ({
  id: it.id,
  title: it.title || '',
  img: it.img || '',
  durations: it.durations || '',
  channel: it.channel || '',
  channelId: it.channelId || '',
  siteId: it.siteId || ''
})
watchEffect(() => {
  const web = (list) =>
    list
      .filter((it) => it && /^https?:/.test(it.id) && !it.tv)
      .slice(0, 30)
      .map(remoteItem)
  const out = []
  const add = (id, title, items) => items.length && out.push({ id, title, items })
  add('results', lastQuery.value ? `Поиск «${lastQuery.value}»` : 'Результаты', web(videos.value))
  add('progress', 'Продолжить просмотр', web(lib.progress.value))
  add('queue', 'Очередь', web(lib.queue.value))
  const recItems = [recs.state.hero, ...recs.state.rows.flatMap((r) => r.items)].filter(Boolean)
  add('recs', 'Рекомендации', web(recItems))
  add('later', 'Смотреть позже', web(lib.later.value))
  window.api.remoteLists(out)
})

/* ------------------------------------------------------------------ *
 *  Recordings of TV broadcasts: a small status in the corner
 * ------------------------------------------------------------------ */
const now = ref(Date.now())
setInterval(() => (now.value = Date.now()), 1000)
const shownRecordings = recordings
const hasLibrary = computed(
  () => lib.progress.value.length + lib.queue.value.length + lib.later.value.length > 0
)
const showFile = (file) => window.api.showInFolder(file)
const pipBackNow = () => window.api.pipBack({})

// the start screen shows: recommendations are rebuilt if old or the taste has moved
watch(
  () => mode.value === 'video' && !videos.value.length && !searching.value && !current.value,
  (home) => home && recs.refreshIfNeeded(),
  { immediate: true }
)

onMounted(() => {
  window.api.onPipClosed(onPipClosed)
  window.api.onRemoteCommand(onRemoteCommand)
  // Keep the hidden scraping webview zoomed out so many result cards fit the
  // viewport at once (lazy-rendered lists only populate what's near the fold).
  scraperEl.value?.addEventListener('dom-ready', () => {
    scraperEl.value.setZoomFactor(activeSite.value?.zoom || 0.25)
  })
})
</script>

<template>
  <div class="view" @scroll="onScroll">
    <NavBar
      v-model:query="navQuery"
      v-model:mode="mode"
      :dark="dark"
      :shazam-state="shazamState"
      @search="onNavSearch"
      @movie="openMovie(false)"
      @shazam="toggleShazam"
      @song-link="songOpen = true"
      @settings="showSettings = true"
      @toggle-theme="dark = !dark"
    />
    <webview ref="scraperEl" class="scraper" src="https://www.youtube.com"></webview>

    <main class="content">
      <TvView
        v-if="mode === 'tv'"
        :current-id="current?.item.tv ? current.item.id : ''"
        :playing="playback.playing"
        @select="selectChannel"
      />

      <!-- start screen -->
      <template v-else-if="!videos.length && !searching">
        <section class="empty" :class="{ compact: hasLibrary }">
          <div class="empty-icon">
            <svg-icon type="mdi" width="34" height="34" :path="mdiMovieSearchOutline" />
          </div>
          <h1>Найди, что посмотреть</h1>
          <p>
            Ищи видео в выбранном источнике. Качество переключается прямо во время просмотра, а
            любой ролик можно скачать.
          </p>

          <div class="tips">
            <div class="tip">
              <kbd>Ctrl K</kbd>
              <span>перейти к поиску</span>
            </div>
            <div class="tip">
              <svg-icon type="mdi" width="18" height="18" :path="mdiMicrophone" />
              <span>узнать песню, которая играет</span>
            </div>
            <div class="tip">
              <kbd>2× клик</kbd>
              <span>свернуть плеер в угол</span>
            </div>
          </div>

          <div v-if="recent.length" class="recent">
            <div class="recent-title">
              <svg-icon type="mdi" width="14" height="14" :path="mdiHistory" />
              Недавние запросы
            </div>
            <div class="recent-list">
              <button
                v-for="r in recent"
                :key="r"
                class="recent-chip"
                @click="searchFromHistory(r)"
              >
                {{ r }}
              </button>
            </div>
          </div>
        </section>

        <RecSection v-if="mode === 'video'" @open="openVideo" />

        <div class="library">
          <LibraryRow
            v-if="lib.progress.value.length"
            title="Продолжить просмотр"
            :items="lib.progress.value"
            with-progress
            @open="openVideo"
            @remove="(it) => lib.forgetProgress(it.id)"
          />
          <LibraryRow
            v-if="lib.queue.value.length"
            title="Очередь"
            :items="lib.queue.value"
            action="Очистить"
            @open="(it) => (lib.removeFromQueue(it.id), openVideo(it))"
            @remove="(it) => lib.removeFromQueue(it.id)"
            @action="lib.clearQueue()"
          />
          <LibraryRow
            v-if="lib.later.value.length"
            title="Смотреть позже"
            :items="lib.later.value"
            @open="openVideo"
            @remove="(it) => lib.toggleLater(it)"
          />
        </div>
      </template>

      <template v-else>
        <div class="results-head">
          <h2>
            <template v-if="searching">Ищу «{{ lastQuery }}»…</template>
            <template v-else>
              Результаты по «<span class="q">{{ lastQuery }}</span
              >»
            </template>
          </h2>
          <span v-if="!searching" class="count">{{ videos.length }}</span>
        </div>

        <div v-if="searching" class="skeletons" aria-hidden="true">
          <div v-for="n in 12" :key="n" class="skeleton">
            <div class="sk-thumb"></div>
            <div class="sk-line"></div>
            <div class="sk-line short"></div>
          </div>
        </div>
        <VideoGrid
          v-else
          :videos="videos"
          :current-id="current?.item.id || ''"
          :playing="playback.playing"
          :time="playback.time"
          :duration="playback.duration"
          @select="selectVideo"
          @download="download"
        />

        <div v-if="loadingMore" class="more">
          <svg-icon type="mdi" class="spin" width="22" height="22" :path="mdiLoading" />
          Загружаю ещё…
        </div>
      </template>
    </main>
  </div>

  <VideoPlayer
    v-if="current"
    ref="playerRef"
    :source="current.source"
    @close="closePlayer"
    @next="playNext"
    @prev="playRelative(-1)"
    @float="floatPlayer"
    @download="(quality) => download(current.item, quality)"
    @find-movie="openMovie(true)"
    @stream-state="(ok) => current?.item.tv && tv.markHealth(current.item.id, ok)"
    @playing="(v) => (playback.playing = v)"
    @progress="onProgress"
  />

  <!-- the video moved into the floating window -->
  <div v-if="floating" class="floating-note">
    <svg-icon type="mdi" width="18" height="18" :path="mdiPictureInPictureBottomRight" />
    <span class="fn-title">{{ floating.source.title }}</span>
    <button title="Вернуть в приложение" @click="pipBackNow">
      <svg-icon type="mdi" width="16" height="16" :path="mdiArrowExpandAll" /> Вернуть
    </button>
  </div>

  <!-- TV recordings -->
  <div v-if="shownRecordings.length" class="recs">
    <div v-for="r in shownRecordings" :key="r.id" class="rec" :class="r.state">
      <i v-if="r.state === 'recording'" class="dot"></i>
      <span class="rec-title">{{ r.title }}</span>
      <template v-if="r.state === 'recording'">
        <span class="rec-time">{{ fmtTime((now - r.startedAt) / 1000) }}</span>
        <button title="Остановить запись" @click="stopRec(r.id)">
          <svg-icon type="mdi" width="16" height="16" :path="mdiStop" />
        </button>
      </template>
      <span v-else-if="r.state === 'saving'" class="rec-note">сохраняю…</span>
      <template v-else>
        <span class="rec-note">{{ r.state === 'failed' ? 'не записалось' : 'сохранено' }}</span>
        <button v-if="r.state === 'done'" @click="showFile(r.file)">Показать</button>
        <button title="Убрать" @click="forgetRec(r.id)">✕</button>
      </template>
    </div>
  </div>

  <transition name="fade">
    <div v-if="loading" class="loading-overlay">
      <!-- the cover, huge and blurred: the screen takes the video's colours -->
      <div
        v-if="loadingItem?.img"
        class="loading-ambient"
        :style="{ backgroundImage: `url(${loadingItem.img})` }"
      ></div>
      <div class="loading-card">
        <div class="loading-cover">
          <img v-if="loadingItem?.img" :src="loadingItem.img" alt="" />
          <div class="loading-shine"></div>
          <div class="loading-eq">
            <i v-for="n in 5" :key="n" :style="{ animationDelay: n * -0.17 + 's' }"></i>
          </div>
        </div>
        <div class="loading-text">
          <div class="loading-status">Готовлю видео<span class="loading-dots"></span></div>
          <div v-if="loadingItem?.title" class="loading-title">{{ loadingItem.title }}</div>
          <div class="loading-bar"><span></span></div>
        </div>
        <button class="loading-cancel" @click="cancelOpen">Отмена</button>
      </div>
    </div>
  </transition>

  <transition name="toast">
    <div v-if="shazamToast" class="toast">{{ shazamToast }}</div>
  </transition>

  <SaveJobs />

  <DownloadProgress v-if="pending.active" :title="pending.title" :percent="pending.percent" />

  <MovieFinder
    v-if="movie.open"
    :grab-frame="current ? () => playerRef?.captureFrame() : null"
    :live="!!current?.item.tv"
    :auto="movie.auto"
    @close="movie.open = false"
    @search="searchFilm"
  />

  <SongFinder v-if="songOpen" @close="songOpen = false" @search="searchFilm" />

  <SiteSettings v-if="showSettings" :test-search="testSearch" @close="showSettings = false" />
</template>

<style scoped>
.view {
  height: 100vh;
  overflow-y: auto;
  background:
    radial-gradient(1100px 420px at 50% -120px, rgba(var(--accent-rgb), 0.1), transparent 70%),
    var(--bg);
  color: var(--text);
}

.library {
  max-width: 1200px;
  margin: 18px auto 0;
}

.empty.compact {
  padding-top: 4vh;
}

.floating-note {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 1700;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 420px;
  padding: 10px 10px 10px 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-lg);
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  color: var(--text-2);
  font-size: 13px;
}

.fn-title {
  overflow: hidden;
  color: var(--text);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.floating-note button,
.rec button {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  padding: 5px 12px;
  border: none;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font: 600 12px/1.3 var(--font-sans);
  cursor: pointer;
}

.recs {
  position: fixed;
  top: 132px;
  right: 20px;
  z-index: 1800;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rec {
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 380px;
  padding: 8px 8px 8px 14px;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  font-size: 13px;
}

.rec .dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #ff4d5e;
  animation: rec-blink 1.2s ease-in-out infinite;
}

@keyframes rec-blink {
  50% {
    opacity: 0.3;
  }
}

.rec-title {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rec-time {
  color: var(--text-2);
  font: 500 12px/1 var(--font-mono);
}

.rec-note {
  color: var(--text-3);
  font-size: 12px;
  white-space: nowrap;
}

.rec.recording button {
  background: #e5484d;
}

.scraper {
  position: absolute;
  width: 500px;
  height: 400px;
  opacity: 0;
  pointer-events: none;
}

.content {
  max-width: 1760px;
  margin: 0 auto;
  padding: 8px 28px 56px;
}

/* ---------- start screen ---------- */
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  max-width: 640px;
  margin: 0 auto;
  padding: 9vh 0 0;
  text-align: center;
  animation: rise 0.5s var(--ease) both;
}

@keyframes rise {
  from {
    opacity: 0;
    transform: translateY(12px);
  }
}

.empty-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 76px;
  height: 76px;
  margin-bottom: 26px;
  border: 1px solid rgba(var(--accent-rgb), 0.35);
  border-radius: 24px;
  background: var(--accent-soft);
  color: var(--accent-text);
  box-shadow: 0 18px 50px rgba(var(--accent-rgb), 0.22);
}

.empty h1 {
  font-size: 34px;
  font-weight: 700;
  letter-spacing: -0.035em;
  line-height: 1.15;
}

.empty p {
  max-width: 470px;
  margin-top: 14px;
  color: var(--text-2);
  font-size: 15px;
  line-height: 1.6;
}

.tips {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
  margin-top: 30px;
}

.tip {
  display: flex;
  align-items: center;
  gap: 9px;
  height: 36px;
  padding: 0 14px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--text-2);
  font-size: 13px;
}

.recent {
  width: 100%;
  margin-top: 46px;
}

.recent-title {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin-bottom: 14px;
  color: var(--text-3);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.recent-list {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
}

.recent-chip {
  max-width: 260px;
  height: 32px;
  padding: 0 14px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--surface);
  color: var(--text);
  font: 400 13px/1 var(--font-sans);
  white-space: nowrap;
  text-overflow: ellipsis;
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background 0.15s ease,
    transform 0.15s ease;
}

.recent-chip:hover {
  border-color: rgba(var(--accent-rgb), 0.55);
  background: var(--accent-soft);
  transform: translateY(-1px);
}

/* ---------- results ---------- */
.results-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 0 4px;
}

.results-head h2 {
  font-size: 18px;
  font-weight: 650;
  letter-spacing: -0.02em;
}

.results-head .q {
  color: var(--accent-text);
}

.results-head .count {
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--text-2);
  font: 500 12px/18px var(--font-mono);
}

.skeletons {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
  gap: 22px;
  padding: 18px 0;
}

.skeleton {
  padding-bottom: 14px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--surface);
}

.sk-thumb,
.sk-line {
  background: linear-gradient(
    100deg,
    var(--surface-2) 30%,
    var(--surface-3) 50%,
    var(--surface-2) 70%
  );
  background-size: 300% 100%;
  animation: shimmer 1.4s linear infinite;
}

.sk-thumb {
  aspect-ratio: 16 / 9;
  margin-bottom: 14px;
}

.sk-line {
  height: 12px;
  margin: 0 14px 9px;
  border-radius: 6px;
}

.sk-line.short {
  width: 55%;
}

@keyframes shimmer {
  from {
    background-position: 100% 0;
  }

  to {
    background-position: -100% 0;
  }
}

.more {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 8px 0 20px;
  color: var(--text-2);
  font-size: 13px;
}

/* ---------- overlays ---------- */
.loading-overlay {
  position: fixed;
  inset: 0;
  z-index: 1500;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: rgba(5, 6, 9, 0.62);
  backdrop-filter: blur(14px) saturate(1.2);
}

.loading-ambient {
  position: absolute;
  inset: -20%;
  background-position: center;
  background-size: cover;
  filter: blur(90px) saturate(1.6);
  opacity: 0.45;
  animation: loading-breathe 4s ease-in-out infinite;
}

@keyframes loading-breathe {
  50% {
    opacity: 0.3;
    transform: scale(1.06);
  }
}

.loading-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  width: min(400px, 86vw);
  padding: 18px 18px 16px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 26px;
  background:
    radial-gradient(120% 60% at 50% 0%, rgba(var(--accent-rgb), 0.18), transparent 70%),
    rgba(16, 18, 24, 0.82);
  box-shadow:
    0 40px 100px rgba(0, 0, 0, 0.6),
    0 0 0 1px rgba(255, 255, 255, 0.04) inset;
  color: #fff;
  animation: loading-in 0.35s cubic-bezier(0.2, 0.9, 0.25, 1.15);
}

@keyframes loading-in {
  from {
    opacity: 0;
    transform: translateY(14px) scale(0.95);
  }
}

.loading-cover {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border-radius: 16px;
  background: linear-gradient(135deg, rgba(var(--accent-rgb), 0.35), #1b1e27 60%);
  box-shadow: 0 18px 40px rgba(0, 0, 0, 0.5);
}

.loading-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  filter: brightness(0.55) saturate(1.1);
  transform: scale(1.04);
  animation: loading-zoom 8s ease-in-out infinite alternate;
}

@keyframes loading-zoom {
  to {
    transform: scale(1.14);
  }
}

/* a sheen sweeping over the cover */
.loading-shine {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    105deg,
    transparent 30%,
    rgba(255, 255, 255, 0.16) 45%,
    transparent 60%
  );
  background-size: 250% 100%;
  animation: loading-shine 2.2s ease-in-out infinite;
}

@keyframes loading-shine {
  from {
    background-position: 130% 0;
  }
  to {
    background-position: -130% 0;
  }
}

/* the loader: equalizer bars in the player's colours */
.loading-eq {
  position: absolute;
  left: 50%;
  top: 50%;
  display: flex;
  align-items: flex-end;
  gap: 6px;
  height: 46px;
  transform: translate(-50%, -50%);
  filter: drop-shadow(0 0 12px rgba(var(--accent-rgb), 0.8));
}

.loading-eq i {
  width: 8px;
  height: 100%;
  border-radius: 4px;
  background: linear-gradient(
    0deg,
    var(--accent),
    color-mix(in oklab, var(--accent), #ff3df2 55%) 60%,
    #fff
  );
  transform-origin: bottom;
  animation: loading-bar 0.9s ease-in-out infinite;
}

@keyframes loading-bar {
  0%,
  100% {
    transform: scaleY(0.25);
  }
  50% {
    transform: scaleY(1);
  }
}

.loading-text {
  width: 100%;
  margin-top: 14px;
  text-align: center;
}

.loading-status {
  color: rgba(255, 255, 255, 0.6);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.loading-dots::after {
  content: '';
  display: inline-block;
  width: 1.2em;
  text-align: left;
  animation: loading-dots 1.2s steps(4) infinite;
}

@keyframes loading-dots {
  0% {
    content: '';
  }
  25% {
    content: '.';
  }
  50% {
    content: '..';
  }
  75% {
    content: '...';
  }
}

.loading-title {
  display: -webkit-box;
  margin-top: 6px;
  overflow: hidden;
  color: #fff;
  font-size: 16px;
  font-weight: 700;
  line-height: 1.35;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

/* an indeterminate line in the equalizer's colours */
.loading-bar {
  position: relative;
  height: 3px;
  margin-top: 14px;
  overflow: hidden;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.08);
}

.loading-bar span {
  position: absolute;
  inset: 0 auto 0 0;
  width: 40%;
  border-radius: 3px;
  background: linear-gradient(
    90deg,
    transparent,
    var(--accent),
    color-mix(in oklab, var(--accent), #ff3df2 55%),
    transparent
  );
  animation: loading-run 1.4s ease-in-out infinite;
}

@keyframes loading-run {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(250%);
  }
}

.loading-cancel {
  margin-top: 14px;
  height: 32px;
  padding: 0 18px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  color: rgba(255, 255, 255, 0.75);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s;
}

.loading-cancel:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
}

.toast {
  position: fixed;
  top: 132px;
  left: 50%;
  z-index: 2100;
  max-width: min(640px, 86vw);
  padding: 11px 20px;
  overflow: hidden;
  border: 1px solid var(--border-strong);
  border-radius: 18px;
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  color: var(--text);
  font-size: 14px;
  line-height: 1.4;
  text-align: center;
  transform: translateX(-50%);
  pointer-events: none;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

.toast-enter-active,
.toast-leave-active {
  transition:
    opacity 0.25s ease,
    transform 0.25s var(--ease);
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translate(-50%, -10px);
}
</style>

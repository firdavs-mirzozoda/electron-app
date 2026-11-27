<script setup>
import { computed, onMounted, reactive, ref, watch, watchEffect } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import { mdiHistory, mdiLoading, mdiMicrophone, mdiMovieSearchOutline } from '@mdi/js'
import DownloadProgress from './DownloadProgress.vue'
import NavBar from './NavBar.vue'
import SiteSettings from './SiteSettings.vue'
import TvView from './TvView.vue'
import VideoGrid from './VideoGrid.vue'
import VideoPlayer from './VideoPlayer.vue'
import { useDownloads } from '../../composables/useDownloads'
import { useSearchHistory } from '../../composables/useSearchHistory'
import { useShazam } from '../../composables/useShazam'
import { useSites } from '../../composables/useSites'
import { useTv } from '../../composables/useTv'
import { loadString, save } from '../../lib/storage'
import { scrapeSite } from '../../lib/scrape'

const { activeSite } = useSites()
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
const searching = ref(false) // a search is running: skeleton cards
const loading = ref(false) // a video is being opened: blocking overlay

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

function closePlayer() {
  if (current.value?.item.tv) window.api.tvSession(null)
  current.value = null
  playback.playing = false
  playback.time = 0
  playback.duration = 0
}

async function openVideo(item) {
  if (!item || !item.id) return
  closePlayer()
  loading.value = true
  let source
  try {
    source = await window.api.play(item.id, activeSite.value?.ytdlpFormat)
  } catch (e) {
    source = {
      success: false,
      error: 'Не удалось получить видео',
      detailing: String(e?.message || e)
    }
  }
  loading.value = false

  if (!source || !source.success || !(source.master || source.video)) {
    alert(source?.detailing || source?.error || 'Видео недоступно для воспроизведения')
    return
  }

  // An HLS master carries every quality → hls.js plays it and the quality
  // menu switches seamlessly. Otherwise: the selected URLs + progressive ladder.
  const video = source.master || source.video
  console.info('[stream]', source.master ? 'HLS' : 'progressive', video)
  current.value = {
    item,
    source: {
      title: item.title || '',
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
    source: { title: ch.name, video: ch.url, audio: '', ladder: [], ladderAudio: '', live: true }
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
}

onMounted(() => {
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
      @shazam="toggleShazam"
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
      <section v-else-if="!videos.length && !searching" class="empty">
        <div class="empty-icon">
          <svg-icon type="mdi" width="34" height="34" :path="mdiMovieSearchOutline" />
        </div>
        <h1>Найди, что посмотреть</h1>
        <p>
          Ищи видео в выбранном источнике. Качество переключается прямо во время просмотра, а любой
          ролик можно скачать.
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
            <button v-for="r in recent" :key="r" class="recent-chip" @click="searchFromHistory(r)">
              {{ r }}
            </button>
          </div>
        </div>
      </section>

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
    @next="playRelative(1)"
    @prev="playRelative(-1)"
    @download="(quality) => download(current.item, quality)"
    @playing="(v) => (playback.playing = v)"
    @progress="onProgress"
  />

  <transition name="fade">
    <div v-if="loading" class="loading-overlay">
      <div class="loading-card">
        <svg-icon type="mdi" class="spin" width="26" height="26" :path="mdiLoading" />
        <span>Готовлю видео…</span>
      </div>
    </div>
  </transition>

  <transition name="toast">
    <div v-if="shazamToast" class="toast">{{ shazamToast }}</div>
  </transition>

  <DownloadProgress v-if="pending.active" :title="pending.title" :percent="pending.percent" />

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
  background: rgba(5, 6, 9, 0.55);
  backdrop-filter: blur(6px);
}

.loading-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 16px 24px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-lg);
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  color: var(--text);
  font-size: 14px;
  font-weight: 500;
}

.loading-card .spin {
  color: var(--accent);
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
  border-radius: 999px;
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  color: var(--text);
  font-size: 14px;
  white-space: nowrap;
  text-overflow: ellipsis;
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

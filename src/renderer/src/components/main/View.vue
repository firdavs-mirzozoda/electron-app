<script setup>
import { onMounted, reactive, ref } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import { mdiLoading } from '@mdi/js'
import DownloadProgress from './DownloadProgress.vue'
import NavBar from './NavBar.vue'
import SiteSettings from './SiteSettings.vue'
import VideoGrid from './VideoGrid.vue'
import VideoPlayer from './VideoPlayer.vue'
import { useDownloads } from '../../composables/useDownloads'
import { useSearchHistory } from '../../composables/useSearchHistory'
import { useShazam } from '../../composables/useShazam'
import { useSites } from '../../composables/useSites'
import { scrapeSite } from '../../lib/scrape'

const { activeSite } = useSites()
const { addToHistory } = useSearchHistory()
const { pending, download } = useDownloads()

const dark = ref(true)
const showSettings = ref(false)
const loading = ref(false)

// hidden <webview> that loads a site's search page for DOM scraping
const scraperEl = ref(null)

/* ------------------------------------------------------------------ *
 *  Search
 * ------------------------------------------------------------------ */
const query = ref('')
const lastQuery = ref('')
const videos = ref([])
const loadingMore = ref(false)

async function search(text) {
  const q = text.trim()
  if (!q) return
  addToHistory(q)
  lastQuery.value = q
  closePlayer()
  videos.value = []
  loading.value = true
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
    loading.value = false
  }
}

// infinite scroll: near the bottom, ask the site for the next page of results
async function onScroll(e) {
  const el = e.target
  if (el.scrollTop + el.clientHeight < el.scrollHeight - 60) return
  if (loading.value || loadingMore.value || !videos.value.length || !lastQuery.value) return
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

function selectVideo(item) {
  if (current.value?.item.id === item.id) playerRef.value?.togglePlay()
  else openVideo(item)
}

function playRelative(step) {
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
  <div class="view" :class="{ dark }" @scroll="onScroll">
    <NavBar
      v-model:query="query"
      :dark="dark"
      :shazam-state="shazamState"
      @search="search"
      @shazam="toggleShazam"
      @settings="showSettings = true"
      @toggle-theme="dark = !dark"
    />
    <webview ref="scraperEl" class="scraper" src="https://www.youtube.com"></webview>
    <VideoGrid
      :videos="videos"
      :current-id="current?.item.id || ''"
      :playing="playback.playing"
      :time="playback.time"
      :duration="playback.duration"
      @select="selectVideo"
      @download="download"
    />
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

  <div v-if="loading" class="loading-overlay">
    <svg-icon type="mdi" class="spin" width="50" height="50" fill="white" :path="mdiLoading" />
  </div>

  <transition name="fade">
    <div v-if="shazamToast" class="shazam-toast">{{ shazamToast }}</div>
  </transition>

  <DownloadProgress v-if="pending.active" :title="pending.title" :percent="pending.percent" />

  <SiteSettings
    v-if="showSettings"
    :dark="dark"
    :test-search="testSearch"
    @close="showSettings = false"
  />
</template>

<style scoped>
.view {
  min-height: 100vh;
  background: #ffffff;
  color: #0f0f0f;
  transition:
    background 0.25s ease,
    color 0.25s ease;
  overflow: auto;
}

.view.dark {
  background: #0f0f0f;
  color: #f1f1f1;
}

.scraper {
  position: absolute;
  width: 500px;
  height: 400px;
  opacity: 0;
  pointer-events: none;
}

.loading-overlay {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: rgba(0, 0, 0, 0.6);
  z-index: 1500;
}

.shazam-toast {
  position: fixed;
  top: 70px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2100;
  max-width: 80vw;
  padding: 10px 18px;
  border-radius: 999px;
  background: rgba(20, 20, 20, 0.92);
  color: #fff;
  font-size: 14px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.35);
  pointer-events: none;
}

.fade-enter-active,
.fade-leave-active {
  transition:
    opacity 0.25s ease,
    transform 0.25s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
  transform: translate(-50%, -8px);
}
</style>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import {
  mdiClose,
  mdiCog,
  mdiDownload,
  mdiEqualizer,
  mdiEqualizerOutline,
  mdiFullscreen,
  mdiFullscreenExit,
  mdiLoading,
  mdiPause,
  mdiPlay,
  mdiSkipNext,
  mdiSkipPrevious,
  mdiVolumeHigh,
  mdiVolumeLow,
  mdiVolumeMedium,
  mdiVolumeOff
} from '@mdi/js'
import Hls from 'hls.js'
import { QUALITIES } from '../../composables/useDownloads'
import { useEqualizer } from '../../composables/useEqualizer'
import { fmtTime } from '../../lib/format'
import { loadString, save } from '../../lib/storage'

// View.vue mounts a new player for every video, so `source` is read once here.
const props = defineProps({
  // { title, video, audio, ladder: [{ height, url, hasAudio }], ladderAudio }
  source: { type: Object, required: true }
})
const emit = defineEmits(['close', 'next', 'prev', 'download', 'playing', 'progress'])

const videoEl = ref(null)
const audioEl = ref(null)
const previewEl = ref(null)
const eqCanvas = ref(null)

// src/audio change when a progressive quality is picked; a separate audio
// track is set when the video stream has none.
const url = reactive({ src: props.source.video, audio: props.source.audio || '' })
const ladder = props.source.ladder || []

const isPlay = ref(true)
const time = ref(0)
const duration = ref(0)
watch(isPlay, (v) => emit('playing', v), { immediate: true })

const {
  enabled: eqEnabled,
  toggle: toggleEq,
  start: startEq,
  route: routeAudio,
  resume: resumeAudio
} = useEqualizer(eqCanvas, isPlay)

function isHlsUrl(u) {
  return typeof u === 'string' && (u.includes('.m3u8') || u.includes('/manifest/'))
}

function soundEl() {
  return url.audio ? audioEl.value : videoEl.value
}

/* ------------------------------------------------------------------ *
 *  Quality — like YouTube: with an HLS master every quality is in one
 *  stream, and hls.js changes it at the next segment without stopping.
 *  Sites without HLS fall back to swapping the progressive URL in place.
 * ------------------------------------------------------------------ */
let hls = null
const hlsActive = ref(false)
const hlsLevels = ref([]) // [{ index, height, bitrate }], highest first
const progressiveHeight = ref(ladder.find((l) => l.url === url.src)?.height || 0)
const playingHeight = ref(0) // what hls.js is actually playing right now
const qualityPref = ref(loadString('quality-pref', 'auto')) // 'auto' | '720' ...
const qualityMenuOpen = ref(false)

// the level for a wanted height, or the closest one below it
function levelForHeight(pref) {
  if (pref === 'auto') return null
  const h = Number(pref)
  return (
    hlsLevels.value.find((l) => l.height <= h) ||
    hlsLevels.value[hlsLevels.value.length - 1] ||
    null
  )
}

const qualityOptions = computed(() => {
  const toOption = (height) => ({ value: String(height), label: height + 'p', hd: height >= 720 })
  if (hlsLevels.value.length) {
    const autoLabel =
      playingHeight.value && qualityPref.value === 'auto'
        ? `Авто (${playingHeight.value}p)`
        : 'Авто'
    return [{ value: 'auto', label: autoLabel }, ...hlsLevels.value.map((l) => toOption(l.height))]
  }
  return ladder.map((l) => toOption(l.height))
})

const currentHeight = computed(() =>
  hlsActive.value ? playingHeight.value : progressiveHeight.value
)

function selectQuality(value) {
  qualityMenuOpen.value = false
  qualityPref.value = value
  save('quality-pref', value)

  if (hls && hlsLevels.value.length) {
    // nextLevel = switch at the next segment boundary: no stop, no rebuffer
    hls.nextLevel = value === 'auto' ? -1 : (levelForHeight(value)?.index ?? -1)
    return
  }

  const entry = ladder.find((l) => String(l.height) === value)
  const v = videoEl.value
  if (!entry || !v || entry.height === progressiveHeight.value) return
  // progressive: swap the URL in place, keep position and play state;
  // a separate audio track keeps playing through the swap
  const t = v.currentTime
  const wasPlaying = !v.paused
  progressiveHeight.value = entry.height
  url.src = entry.url
  if (entry.hasAudio) url.audio = ''
  else if (!url.audio) url.audio = props.source.ladderAudio || ''
  v.src = entry.url
  v.addEventListener(
    'loadedmetadata',
    () => {
      v.currentTime = t
      if (wasPlaying) v.play().catch(() => {})
      applyVolume()
      syncAudio(true)
    },
    { once: true }
  )
}

function destroyHls() {
  if (!hls) return
  try {
    hls.destroy()
  } catch {
    // already torn down
  }
  hls = null
  hlsActive.value = false
}

function attachSource() {
  const v = videoEl.value
  if (!v || !url.src) return

  if (!isHlsUrl(url.src) || !Hls.isSupported()) {
    v.src = url.src
    v.play().catch(() => {})
    return
  }

  hlsActive.value = true
  // enableWorker:false — the renderer CSP (script-src 'self') blocks blob: workers.
  hls = new Hls({ enableWorker: false, lowLatencyMode: false })
  hls.loadSource(url.src)
  hls.attachMedia(v)
  hls.on(Hls.Events.MANIFEST_PARSED, () => {
    // one entry per height (the highest-bitrate variant of it)
    const best = new Map()
    for (const [index, l] of hls.levels.entries()) {
      if (!l.height) continue
      const prev = best.get(l.height)
      if (!prev || l.bitrate > prev.bitrate) {
        best.set(l.height, { index, height: l.height, bitrate: l.bitrate })
      }
    }
    hlsLevels.value = [...best.values()].sort((a, b) => b.height - a.height)
    // start straight at the quality the user picked last time
    const lvl = levelForHeight(qualityPref.value)
    if (lvl) hls.currentLevel = lvl.index
    v.play().catch(() => {})
  })
  hls.on(Hls.Events.LEVEL_SWITCHED, (_evt, data) => {
    playingHeight.value = hls?.levels?.[data.level]?.height || 0
  })
  hls.on(Hls.Events.ERROR, (_evt, data) => {
    if (!data || !data.fatal) return
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
      console.warn('hls network error', data.details)
      hls.startLoad()
    } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
      hls.recoverMediaError()
    } else {
      destroyHls()
      alert('Не удалось воспроизвести поток: ' + (data.details || 'HLS error'))
    }
  })
}

function onVideoError() {
  if (hlsActive.value || !url.src) return
  const err = videoEl.value && videoEl.value.error
  console.error('video error', err && err.code, err && err.message, url.src)
}

/* ------------------------------------------------------------------ *
 *  Volume
 * ------------------------------------------------------------------ */
const volume = ref(Math.min(1, Math.max(0, Number(loadString('volume', '1')) || 1)))
const muted = ref(loadString('muted') === '1')

function applyVolume() {
  const el = soundEl()
  if (el) {
    el.volume = volume.value
    el.muted = muted.value
  }
  if (url.audio && videoEl.value) videoEl.value.muted = true
  save('volume', String(volume.value))
  save('muted', muted.value ? '1' : '0')
}

function toggleMute() {
  muted.value = !muted.value
  applyVolume()
}

function onVolumeInput(e) {
  volume.value = Number(e.target.value)
  muted.value = false
  applyVolume()
}

const volIcon = computed(() => {
  if (muted.value || volume.value === 0) return mdiVolumeOff
  if (volume.value < 0.33) return mdiVolumeLow
  if (volume.value < 0.7) return mdiVolumeMedium
  return mdiVolumeHigh
})

/* ------------------------------------------------------------------ *
 *  Buffering — spinner while the connection can't keep up, plus how much
 *  of the stream is already loaded ahead of playback (grey seek segment).
 * ------------------------------------------------------------------ */
const isBuffering = ref(false)
const bufferedPct = ref(0)

function updateBuffered(v) {
  if (!v || !v.buffered || !v.buffered.length || !v.duration) {
    bufferedPct.value = 0
    return
  }
  // the loaded range that covers (or starts just ahead of) the playhead
  let end = 0
  for (let i = 0; i < v.buffered.length; i++) {
    if (v.buffered.start(i) <= v.currentTime + 0.5) end = Math.max(end, v.buffered.end(i))
  }
  bufferedPct.value = Math.min(100, (end / v.duration) * 100)
}

/* ------------------------------------------------------------------ *
 *  Playback and the separate audio track
 * ------------------------------------------------------------------ */

// Keep the separate audio track (when the stream is split video + audio) glued
// to the <video> element that drives playback.
function syncAudio(force) {
  const v = videoEl.value
  const a = audioEl.value
  if (!v || !a || !url.audio) return
  if (a.playbackRate !== v.playbackRate) a.playbackRate = v.playbackRate
  if (v.paused && !a.paused) a.pause()
  // Hard-correct on explicit events (force); otherwise only when drift grows
  // past ~0.5s so we don't hiccup the audio on every timeupdate tick.
  if (force || Math.abs(a.currentTime - v.currentTime) > 0.5) {
    a.currentTime = v.currentTime
  }
  if (!v.paused && a.paused && isPlay.value) a.play().catch(() => {})
}

function onVideoPlay() {
  isPlay.value = true
  isBuffering.value = false
  applyVolume()
  resumeAudio()
  const a = audioEl.value
  if (a && url.audio) {
    syncAudio(true)
    a.play().catch(() => {})
  }
}

function onVideoPause() {
  isPlay.value = false
  if (audioEl.value && url.audio) audioEl.value.pause()
}

// Video is stalling to buffer (typically a slow connection) — show the
// spinner and hold the audio track without touching play/pause state, then
// let @playing resync and resume it once enough data is back.
function onVideoWaiting() {
  isBuffering.value = true
  if (audioEl.value && url.audio) audioEl.value.pause()
}

// Fires as data keeps arriving even while stalled/paused — timeupdate alone
// wouldn't update the buffered bar during a stall since it only ticks while playing.
function onVideoProgress(e) {
  updateBuffered(e.target)
}

let endReported = false
function onTimeUpdate(e) {
  const v = e.target
  time.value = v.currentTime
  duration.value = v.duration
  emit('progress', time.value, duration.value)
  syncAudio(false)
  updateBuffered(v)
  if (!endReported && v.duration && v.currentTime >= v.duration - 0.4) {
    endReported = true
    emit('next')
  }
}

function togglePlay() {
  // a click on the video while the quality menu is open just closes the menu
  if (qualityMenuOpen.value) {
    qualityMenuOpen.value = false
    return
  }
  const v = videoEl.value
  if (!v) return
  isPlay.value = !isPlay.value
  if (isPlay.value) v.play().catch(() => {})
  else v.pause()
}

/* ------------------------------------------------------------------ *
 *  Seek bar with a hover preview frame (progressive streams only)
 * ------------------------------------------------------------------ */
const hoverPct = ref(-1)
const playedPct = computed(() => (duration.value ? (time.value / duration.value) * 100 : 0))

function onSeekPointer(e) {
  const bar = e.currentTarget
  const rect = bar.getBoundingClientRect()
  const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
  const position = ratio * duration.value
  const preview = previewEl.value

  if (e.type === 'click') {
    const v = videoEl.value
    if (v && duration.value) {
      v.currentTime = position
      syncAudio(true)
    }
  } else if (e.type === 'mousemove') {
    hoverPct.value = ratio * 100
    if (preview && !hlsActive.value && url.src) {
      preview.style.display = 'block'
      preview.style.left = Math.min(rect.width - 80, Math.max(80, ratio * rect.width)) + 'px'
      try {
        preview.currentTime = position
      } catch {
        // metadata not loaded yet
      }
    }
  } else if (e.type === 'mouseleave') {
    hoverPct.value = -1
    if (preview) preview.style.display = 'none'
  }
}

/* ------------------------------------------------------------------ *
 *  Controls auto-hide and the mini (corner) mode
 * ------------------------------------------------------------------ */
const controlsShown = ref(true)
let idleTimer = 0
function pokeControls() {
  controlsShown.value = true
  clearTimeout(idleTimer)
  // controls stay up while the quality menu is open
  idleTimer = setTimeout(() => {
    if (isPlay.value && !qualityMenuOpen.value) controlsShown.value = false
  }, 2600)
}

const mini = ref(loadString('size-mode') === '1')
function toggleMini() {
  mini.value = !mini.value
  save('size-mode', mini.value ? '1' : '0')
}

function onDownloadChange(e) {
  emit('download', e.target.value)
  e.target.selectedIndex = 0
}

onMounted(() => {
  attachSource()
  applyVolume()
  routeAudio(soundEl())
  startEq()
  pokeControls()
  syncAudio(true)
})

onBeforeUnmount(() => {
  clearTimeout(idleTimer)
  destroyHls()
  audioEl.value?.pause()
  videoEl.value?.pause()
})

defineExpose({ togglePlay })
</script>

<template>
  <div
    class="player"
    :class="{ mini, idle: !controlsShown && isPlay }"
    @mousemove="pokeControls"
    @mouseleave="controlsShown = !isPlay"
    @dblclick="toggleMini"
  >
    <video
      ref="videoEl"
      playsinline
      class="player-video"
      crossorigin="anonymous"
      autoplay
      :muted="!!url.audio || muted"
      @timeupdate="onTimeUpdate"
      @play="onVideoPlay"
      @playing="onVideoPlay"
      @pause="onVideoPause"
      @seeked="syncAudio(true)"
      @ratechange="syncAudio(true)"
      @waiting="onVideoWaiting"
      @error="onVideoError"
      @progress="onVideoProgress"
      @loadedmetadata="onVideoProgress"
    ></video>
    <audio
      v-if="url.audio"
      ref="audioEl"
      :src="url.audio"
      crossorigin="anonymous"
      preload="auto"
    ></audio>

    <canvas ref="eqCanvas" class="player-eq" :hidden="!eqEnabled || mini"></canvas>

    <!-- click surface -->
    <div class="player-tap" @click="togglePlay" @dblclick.stop="toggleMini"></div>

    <button v-if="!isPlay" class="player-bigplay" @click.stop="togglePlay">
      <svg-icon type="mdi" width="42" height="42" fill="currentColor" :path="mdiPlay" />
    </button>

    <div
      v-if="isBuffering"
      class="player-buffering"
      title="Буферизация — медленное интернет-соединение"
    >
      <svg-icon
        type="mdi"
        width="32"
        height="32"
        class="spin"
        fill="currentColor"
        :path="mdiLoading"
      />
    </div>

    <div class="player-scrim top"></div>
    <div class="player-scrim bottom"></div>

    <div class="player-top">
      <span class="player-title" :title="source.title">{{ source.title }}</span>
      <div class="player-top-btns">
        <button class="pbtn" :class="{ on: eqEnabled }" title="Эквалайзер" @click.stop="toggleEq">
          <svg-icon
            type="mdi"
            width="20"
            height="20"
            fill="currentColor"
            :path="eqEnabled ? mdiEqualizer : mdiEqualizerOutline"
          />
        </button>
        <button
          class="pbtn"
          :title="mini ? 'Развернуть' : 'Свернуть в угол'"
          @click.stop="toggleMini"
        >
          <svg-icon
            type="mdi"
            width="20"
            height="20"
            fill="currentColor"
            :path="mini ? mdiFullscreen : mdiFullscreenExit"
          />
        </button>
        <button class="pbtn" title="Закрыть" @click.stop="emit('close')">
          <svg-icon type="mdi" width="20" height="20" fill="currentColor" :path="mdiClose" />
        </button>
      </div>
    </div>

    <div class="player-bottom">
      <div
        class="player-seek"
        @click.stop="onSeekPointer"
        @mousemove="onSeekPointer"
        @mouseleave="onSeekPointer"
      >
        <div class="player-seek-track">
          <div class="player-seek-buffered" :style="{ width: bufferedPct + '%' }"></div>
          <div
            v-show="hoverPct >= 0"
            class="player-seek-hover"
            :style="{ width: hoverPct + '%' }"
          ></div>
          <div class="player-seek-fill" :style="{ width: playedPct + '%' }"></div>
          <div class="player-seek-knob" :style="{ left: playedPct + '%' }"></div>
        </div>
        <video
          ref="previewEl"
          class="player-preview"
          muted
          :src="hlsActive ? undefined : url.src || undefined"
        ></video>
      </div>

      <div class="player-row">
        <button class="pbtn" title="Предыдущее" @click.stop="emit('prev')">
          <svg-icon type="mdi" width="24" height="24" fill="currentColor" :path="mdiSkipPrevious" />
        </button>
        <button class="pbtn play" title="Пауза/Плей" @click.stop="togglePlay">
          <svg-icon
            type="mdi"
            width="30"
            height="30"
            fill="currentColor"
            :path="isPlay ? mdiPause : mdiPlay"
          />
        </button>
        <button class="pbtn" title="Следующее" @click.stop="emit('next')">
          <svg-icon type="mdi" width="24" height="24" fill="currentColor" :path="mdiSkipNext" />
        </button>

        <div class="player-vol">
          <button class="pbtn" @click.stop="toggleMute">
            <svg-icon type="mdi" width="22" height="22" fill="currentColor" :path="volIcon" />
          </button>
          <input
            class="player-vol-range"
            type="range"
            min="0"
            max="1"
            step="0.02"
            :value="muted ? 0 : volume"
            @input="onVolumeInput"
            @click.stop
          />
        </div>

        <span class="player-time">
          {{ fmtTime(time) }} <span class="dim">/ {{ fmtTime(duration) }}</span>
        </span>

        <span class="player-spacer"></span>

        <!-- quality, like YouTube's gear menu -->
        <div v-if="qualityOptions.length" class="player-quality" @click.stop>
          <button
            class="pbtn q-btn"
            title="Качество"
            @click.stop="qualityMenuOpen = !qualityMenuOpen"
          >
            <svg-icon type="mdi" width="22" height="22" fill="currentColor" :path="mdiCog" />
            <span v-if="currentHeight >= 720" class="q-hd">HD</span>
          </button>
          <div v-if="qualityMenuOpen" class="q-menu">
            <div class="q-title">Качество</div>
            <button
              v-for="opt in qualityOptions"
              :key="opt.value"
              class="q-item"
              :class="{ active: opt.value === qualityPref }"
              @click.stop="selectQuality(opt.value)"
            >
              <span class="q-check">{{ opt.value === qualityPref ? '✓' : '' }}</span>
              <span class="q-label">{{ opt.label }}</span>
              <span v-if="opt.hd" class="q-hd-tag">HD</span>
            </button>
          </div>
        </div>

        <div class="player-dl">
          <svg-icon type="mdi" width="18" height="18" fill="currentColor" :path="mdiDownload" />
          <select @click.stop @change="onDownloadChange">
            <option value="" hidden>скачать</option>
            <option v-for="q in QUALITIES" :key="q" :value="q">{{ q }}p</option>
          </select>
        </div>

        <button class="pbtn" title="Размер" @click.stop="toggleMini">
          <svg-icon
            type="mdi"
            width="22"
            height="22"
            fill="currentColor"
            :path="mini ? mdiFullscreen : mdiFullscreenExit"
          />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.player {
  position: fixed;
  inset: 0;
  background: #000;
  z-index: 1000;
  overflow: hidden;
  transition:
    inset 0.22s ease,
    width 0.22s ease,
    height 0.22s ease,
    border-radius 0.22s ease;
}

.player.mini {
  inset: auto 16px 16px auto;
  width: 380px;
  height: 224px;
  border-radius: 12px;
  box-shadow: 0 16px 50px rgba(0, 0, 0, 0.55);
}

.player.idle {
  cursor: none;
}

.player.idle .player-top,
.player.idle .player-bottom,
.player.idle .player-scrim {
  opacity: 0;
  pointer-events: none;
}

.player-video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
}

.player-eq {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  width: 100%;
  height: 33%;
  max-height: 150px;
  pointer-events: none;
  z-index: 2;
}

.player-tap {
  position: absolute;
  inset: 0;
  z-index: 3;
}

.player-scrim {
  position: absolute;
  left: 0;
  right: 0;
  z-index: 4;
  pointer-events: none;
  transition: opacity 0.2s ease;
}

.player-scrim.top {
  top: 0;
  height: 88px;
  background: linear-gradient(rgba(0, 0, 0, 0.6), transparent);
}

.player-scrim.bottom {
  bottom: 0;
  height: 150px;
  background: linear-gradient(transparent, rgba(0, 0, 0, 0.75));
}

.player-bigplay {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  z-index: 6;
  width: 74px;
  height: 74px;
  border-radius: 50%;
  border: none;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  background: rgba(20, 20, 20, 0.55);
  backdrop-filter: blur(4px);
  cursor: pointer;
  padding-left: 4px;
}

.player-bigplay:hover {
  background: rgba(56, 189, 248, 0.85);
}

.player-buffering {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  z-index: 6;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 60px;
  height: 60px;
  border-radius: 50%;
  background: rgba(20, 20, 20, 0.5);
  color: #fff;
  pointer-events: none;
}

.player-top {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 7;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  color: #fff;
  transition: opacity 0.2s ease;
}

.player-title {
  flex: 1;
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.8);
}

.player-top-btns {
  display: flex;
  gap: 2px;
}

.player-bottom {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 7;
  padding: 6px 14px 12px;
  color: #fff;
  transition: opacity 0.2s ease;
}

.player-seek {
  position: relative;
  padding: 10px 0;
  cursor: pointer;
}

.player-seek-track {
  position: relative;
  height: 4px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.28);
  transition: height 0.12s ease;
}

.player-seek:hover .player-seek-track {
  height: 6px;
}

.player-seek-buffered,
.player-seek-hover,
.player-seek-fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  border-radius: 3px;
}

.player-seek-buffered {
  background: rgba(255, 255, 255, 0.42);
  transition: width 0.2s ease;
}

.player-seek-hover {
  background: rgba(255, 255, 255, 0.25);
}

.player-seek-fill {
  background: #38bdf8;
}

.player-seek-knob {
  position: absolute;
  top: 50%;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #38bdf8;
  transform: translate(-50%, -50%);
  opacity: 0;
  transition: opacity 0.12s ease;
}

.player-seek:hover .player-seek-knob {
  opacity: 1;
}

.player-preview {
  position: absolute;
  bottom: 22px;
  left: 0;
  width: 150px;
  height: 85px;
  display: none;
  transform: translateX(-50%);
  border-radius: 6px;
  border: 2px solid rgba(255, 255, 255, 0.85);
  background: #000;
  pointer-events: none;
  object-fit: cover;
}

.player-row {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 2px;
}

.pbtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: #fff;
  cursor: pointer;
  padding: 7px;
  border-radius: 8px;
  opacity: 0.9;
  transition:
    background 0.15s ease,
    opacity 0.15s ease,
    transform 0.1s ease;
}

.pbtn:hover {
  background: rgba(255, 255, 255, 0.16);
  opacity: 1;
}

.pbtn:active {
  transform: scale(0.92);
}

.pbtn.on {
  color: #38bdf8;
}

.player-vol {
  display: flex;
  align-items: center;
}

.player-vol-range {
  width: 0;
  opacity: 0;
  height: 4px;
  accent-color: #38bdf8;
  cursor: pointer;
  transition:
    width 0.18s ease,
    opacity 0.18s ease;
}

.player-vol:hover .player-vol-range,
.player-vol-range:focus {
  width: 78px;
  opacity: 1;
  margin: 0 6px 0 2px;
}

.player-time {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  margin-left: 6px;
  white-space: nowrap;
}

.player-time .dim {
  opacity: 0.6;
}

.player-spacer {
  flex: 1;
}

.player-dl {
  display: flex;
  align-items: center;
  gap: 4px;
  color: #fff;
  opacity: 0.9;
}

.player-dl select {
  appearance: none;
  background: transparent;
  border: 1px solid rgba(255, 255, 255, 0.35);
  border-radius: 7px;
  color: #fff;
  font-size: 12px;
  padding: 4px 8px;
  cursor: pointer;
  outline: none;
}

.player-dl select option {
  color: #111;
}

.player-quality {
  position: relative;
  display: flex;
  align-items: center;
}

.q-btn {
  position: relative;
}

.q-hd {
  position: absolute;
  top: 3px;
  right: 1px;
  padding: 0 3px;
  border-radius: 3px;
  background: #e11d48;
  color: #fff;
  font-size: 8px;
  font-weight: 800;
  line-height: 12px;
}

.q-menu {
  position: absolute;
  right: 0;
  bottom: 46px;
  min-width: 200px;
  padding: 6px 0;
  border-radius: 12px;
  background: rgba(28, 28, 28, 0.94);
  backdrop-filter: blur(8px);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
  z-index: 20;
}

.q-title {
  padding: 8px 16px 6px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.55);
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  margin-bottom: 4px;
}

.q-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 16px;
  border: none;
  background: transparent;
  color: #fff;
  font-size: 14px;
  text-align: left;
  cursor: pointer;
}

.q-item:hover {
  background: rgba(255, 255, 255, 0.1);
}

.q-item.active {
  color: #38bdf8;
  font-weight: 600;
}

.q-check {
  width: 14px;
}

.q-label {
  flex: 1;
}

.q-hd-tag {
  font-size: 10px;
  font-weight: 800;
  color: #e11d48;
}

.player.mini .player-quality,
.player.mini .player-eq,
.player.mini .player-title,
.player.mini .player-vol,
.player.mini .player-dl,
.player.mini .player-time,
.player.mini .player-scrim.bottom {
  display: none;
}

.player.mini .player-bottom {
  padding: 4px 8px 8px;
}

.player.mini .player-row {
  gap: 0;
}

.player.mini .player-bigplay {
  width: 54px;
  height: 54px;
}
</style>

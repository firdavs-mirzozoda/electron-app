<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import {
  mdiAlertCircleOutline,
  mdiArrowExpandAll,
  mdiCameraOutline,
  mdiClose,
  mdiClosedCaption,
  mdiClosedCaptionOutline,
  mdiContentCut,
  mdiPictureInPictureBottomRight,
  mdiRecordRec,
  mdiStop,
  mdiCog,
  mdiDownload,
  mdiEqualizer,
  mdiEqualizerOutline,
  mdiFullscreen,
  mdiFullscreenExit,
  mdiLoading,
  mdiMovieSearchOutline,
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
import { eq, useEqualizer } from '../../composables/useEqualizer'
import EqPanel from './EqPanel.vue'
import { fmtTime } from '../../lib/format'
import { frameOfVideo } from '../../lib/frames'
import { loadString, save } from '../../lib/storage'
import { cueAt, parseSubtitles, trackLabel } from '../../lib/subtitles'
import { useRecordings } from '../../composables/useRecordings'

// View.vue mounts a new player for every video, so `source` is read once here.
const props = defineProps({
  // { title, video, audio, ladder: [{ height, url, hasAudio }], ladderAudio, live }
  // live: a TV channel — no seek bar, no download, an HLS stream whatever its URL looks like
  // also: startAt (seconds to start from), poster, subtitles [{ lang, url, ext, auto }],
  // referrer / userAgent (a TV channel's)
  source: { type: Object, required: true },
  // in the floating always-on-top window
  floating: Boolean
})
const emit = defineEmits([
  'close',
  'next',
  'prev',
  'download',
  'playing',
  'progress',
  'find-movie',
  'stream-state',
  'float',
  'back'
])

const videoEl = ref(null)
const audioEl = ref(null)
const previewEl = ref(null)
const eqCanvas = ref(null)

// src/audio change when a progressive quality is picked; a separate audio
// track is set when the video stream has none.
const url = reactive({ src: props.source.video, audio: props.source.audio || '' })
const ladder = props.source.ladder || []
const live = !!props.source.live
const errorMsg = ref('') // the stream could not be played

const isPlay = ref(true)
const time = ref(0)
const duration = ref(0)
watch(isPlay, (v) => emit('playing', v), { immediate: true })

// the visualizer stands on the progress bar (full width) and lights the playhead
const {
  start: startEq,
  route: routeAudio,
  resume: resumeAudio
} = useEqualizer(eqCanvas, isPlay, () => [
  hasSeek.value ? playedPct.value / 100 : -1,
  mini.value ? 10 : 20
])
const hasSeek = computed(() => !live || canRewind.value)
const eqOpen = ref(false)
const playerEl = ref(null)
const eqActive = computed(() => (eq.on && eq.gains.some((g) => g)) || eq.loud)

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
const hlsLevels = ref([]) // [{ index, key, label, height, bitrate }], best first
const progressiveHeight = ref(ladder.find((l) => l.url === url.src)?.height || 0)
const playingHeight = ref(0) // what hls.js is actually playing right now
const playingLabel = ref('')
// TV keeps its own choice: a channel's best level says nothing about a video's
const PREF_KEY = live ? 'tv-quality-pref' : 'quality-pref'
const qualityPref = ref(loadString(PREF_KEY, 'auto')) // 'auto' | a level key: '720' ...
const qualityMenuOpen = ref(false)

// What a level is called: its height, or its bitrate when the stream does not say.
const levelLabel = (l) =>
  l.height ? l.height + 'p' : l.bitrate ? Math.round(l.bitrate / 1000) + ' кбит/с' : 'Поток'

// the level for a saved choice: that very one, or the closest one below its height
function levelForPref(pref) {
  if (pref === 'auto') return null
  const exact = hlsLevels.value.find((l) => l.key === pref)
  if (exact) return exact
  const h = Number(pref)
  return (
    (h && hlsLevels.value.find((l) => l.height && l.height <= h)) ||
    hlsLevels.value[hlsLevels.value.length - 1] ||
    null
  )
}

const qualityOptions = computed(() => {
  const toOption = (height) => ({ value: String(height), label: height + 'p', hd: height >= 720 })
  if (hlsLevels.value.length) {
    const autoLabel =
      playingLabel.value && qualityPref.value === 'auto' ? `Авто (${playingLabel.value})` : 'Авто'
    return [
      { value: 'auto', label: autoLabel },
      ...hlsLevels.value.map((l) => ({ value: l.key, label: l.label, hd: l.height >= 720 }))
    ]
  }
  return ladder.map((l) => toOption(l.height))
})

const currentHeight = computed(() =>
  hlsActive.value ? playingHeight.value : progressiveHeight.value
)

function selectQuality(value) {
  qualityMenuOpen.value = false
  qualityPref.value = value
  save(PREF_KEY, value)

  if (hls && hlsLevels.value.length) {
    // a hand-picked quality replaces the automatic limit set after a stall
    hls.autoLevelCapping = -1
    clearTimeout(capTimer)
    // nextLevel = switch at the next segment boundary: no stop, no rebuffer
    hls.nextLevel = value === 'auto' ? -1 : (levelForPref(value)?.index ?? -1)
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

  if ((!isHlsUrl(url.src) && !live) || !Hls.isSupported()) {
    v.src = url.src
    if (props.source.startAt > 0) {
      v.addEventListener(
        'loadedmetadata',
        () => {
          v.currentTime = props.source.startAt
          syncAudio(true)
        },
        { once: true }
      )
    }
    v.play().catch(() => {})
    return
  }

  hlsActive.value = true
  // enableWorker:false — the renderer CSP (script-src 'self') blocks blob: workers.
  // The rest is tuned for a slow or shaky connection: be careful when guessing the
  // speed, keep more video buffered, and wait and retry long before giving up.
  const policy = (firstByte, total, timeouts, errors) => ({
    default: {
      maxTimeToFirstByteMs: firstByte,
      maxLoadTimeMs: total,
      timeoutRetry: { maxNumRetry: timeouts, retryDelayMs: 0, maxRetryDelayMs: 0 },
      errorRetry: { maxNumRetry: errors, retryDelayMs: 1000, maxRetryDelayMs: 8000 }
    }
  })
  hls = new Hls({
    enableWorker: false,
    lowLatencyMode: false,
    abrBandWidthFactor: 0.85,
    abrBandWidthUpFactor: 0.65,
    maxBufferLength: 30,
    maxMaxBufferLength: 60,
    // live: five minutes of what was shown stay, so the broadcast can be paused and rewound
    backBufferLength: live ? 300 : 30,
    startPosition: !live && props.source.startAt > 0 ? props.source.startAt : -1,
    abrEwmaFastVoD: 2,
    abrEwmaSlowVoD: 5,
    abrEwmaFastLive: 2,
    abrEwmaSlowLive: 5,
    // live: stay a few segments behind the edge so a slow link has room to catch up
    liveSyncDurationCount: 4,
    // a paused broadcast is not pulled back to the edge on its own: "В эфир" does that
    liveMaxLatencyDurationCount: live ? Infinity : 14,
    manifestLoadPolicy: policy(15000, 30000, 3, 4),
    playlistLoadPolicy: policy(15000, 30000, 4, 5),
    fragLoadPolicy: policy(20000, 240000, 4, 6)
  })
  hls.loadSource(url.src)
  hls.attachMedia(v)
  hls.on(Hls.Events.MANIFEST_PARSED, () => {
    // one entry per height (the highest-bitrate variant of it); a level that gives no
    // height is told apart by its bitrate
    const best = new Map()
    for (const [index, l] of hls.levels.entries()) {
      const bitrate = l.bitrate || 0
      const entry = {
        index,
        height: l.height || 0,
        bitrate,
        key: l.height ? String(l.height) : 'b' + Math.round(bitrate / 1000)
      }
      entry.label = levelLabel(entry)
      const prev = best.get(entry.key)
      if (!prev || bitrate > prev.bitrate) best.set(entry.key, entry)
    }
    hlsLevels.value = [...best.values()].sort(
      (a, b) => b.height - a.height || b.bitrate - a.bitrate
    )
    // start straight at the quality the user picked last time
    const lvl = levelForPref(qualityPref.value)
    if (lvl) hls.currentLevel = lvl.index
    v.play().catch(() => {})
  })
  hls.on(Hls.Events.LEVEL_SWITCHED, (_evt, data) => {
    const l = hls?.levels?.[data.level]
    playingHeight.value = l?.height || 0
    playingLabel.value = l ? levelLabel({ height: l.height, bitrate: l.bitrate }) : ''
  })
  let netRetries = 0
  // hls.js weighs its speed estimate by download time, so after a slow spell the quick
  // downloads of a recovered connection barely move it and the quality would stay low
  // for minutes. When the last few segments all came in much faster than the estimate,
  // the estimate is set again from them (a safe fraction), and the usual rules take over.
  const recent = [] // bits/s of the latest finished segments
  let lastReset = 0
  hls.on(Hls.Events.FRAG_LOADED, (_evt, data) => {
    netRetries = 0
    const st = data?.frag?.stats
    const ms = st?.loading ? Math.max(50, st.loading.end - st.loading.start) : 0
    if (!st?.loaded || !ms) return
    recent.push((st.loaded * 8000) / ms)
    if (recent.length > 3) recent.shift()

    const v = videoEl.value
    const ahead = v?.buffered?.length ? v.buffered.end(v.buffered.length - 1) - v.currentTime : 0
    const estimate = hls?.bandwidthEstimate
    if (
      !hls ||
      qualityPref.value !== 'auto' ||
      recent.length < 3 ||
      ahead < 6 ||
      Date.now() - lastReset < 12000 ||
      !Number.isFinite(estimate)
    ) {
      return
    }
    const steady = Math.min(...recent)
    if (steady > estimate * 2) {
      hls.bandwidthEstimate = steady * 0.6
      lastReset = Date.now()
    }
  })
  hls.on(Hls.Events.ERROR, (_evt, data) => {
    if (!data || !data.fatal) return
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR && netRetries < 3) {
      // a hiccup: try again a few times before giving up on the stream
      netRetries++
      console.warn('hls network error', data.details, 'retry', netRetries)
      setTimeout(() => hls?.startLoad(), 1000 * netRetries)
    } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && netRetries < 3) {
      netRetries++
      hls.recoverMediaError()
    } else {
      console.warn('hls fatal error', data.type, data.details)
      destroyHls()
      isBuffering.value = false
      emit('stream-state', false)
      errorMsg.value = live
        ? 'Канал не отвечает или недоступен в вашем регионе'
        : 'Не удалось воспроизвести поток: ' + (data.details || 'HLS error')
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
  clearTimeout(stallTimer)
  stallTimer = 0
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
  watchStall()
}

// In automatic mode a stall that lasts is answered by capping the quality one step
// lower for a while (the estimate of the speed was too hopeful); it lifts by itself.
let stallTimer = 0
let capTimer = 0
function watchStall() {
  if (!hls || qualityPref.value !== 'auto' || stallTimer) return
  stallTimer = setTimeout(() => {
    stallTimer = 0
    if (!hls || !isBuffering.value) return
    const now = hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel
    if (now > 0) {
      hls.autoLevelCapping = now - 1
      clearTimeout(capTimer)
      capTimer = setTimeout(() => {
        if (hls) hls.autoLevelCapping = -1
      }, 45000)
    }
    watchStall() // still stuck? the next step down
  }, 5000)
}

// Fires as data keeps arriving even while stalled/paused — timeupdate alone
// wouldn't update the buffered bar during a stall since it only ticks while playing.
function onVideoProgress(e) {
  updateBuffered(e.target)
}

let endReported = false
// a channel counts as working once the picture actually moves, not on the first "play"
let liveStarted = false
// A channel that shows nothing for a long while is said so (instead of an endless
// spinner) and marked as not working; it keeps loading in case it is just slow.
const SLOW_START = 'Канал долго не отвечает. Можно подождать или включить следующий.'
let startTimer = 0
function onTimeUpdate(e) {
  const v = e.target
  if (live && !liveStarted && v.currentTime > 0.5) {
    liveStarted = true
    clearTimeout(startTimer)
    if (errorMsg.value === SLOW_START) errorMsg.value = ''
    emit('stream-state', true)
  }
  time.value = v.currentTime
  duration.value = v.duration
  if (live && v.seekable?.length) {
    liveStart.value = v.seekable.start(0)
    liveEnd.value = v.seekable.end(v.seekable.length - 1)
    liveLatency.value = Number.isFinite(hls?.targetLatency) ? hls.targetLatency : 0
  }
  emit('progress', time.value, duration.value)
  updatePositionState(v)
  syncAudio(false)
  updateBuffered(v)
  if (!endReported && Number.isFinite(v.duration) && v.currentTime >= v.duration - 0.4) {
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

// Live TV: the part of the broadcast that can be rewound (the server's window plus what
// stays buffered here). The seek bar shows it when it is long enough.
const liveStart = ref(0)
const liveEnd = ref(0)
// "live" playback normally stays a few segments behind the very edge (room for a slow
// connection): only a delay beyond that counts as being behind
const liveLatency = ref(0)
const canRewind = computed(() => live && liveEnd.value - liveStart.value > 20)
const behindLive = computed(() =>
  live ? Math.max(0, liveEnd.value - time.value - liveLatency.value) : 0
)
const atLive = computed(() => behindLive.value < 10)
const seekRange = () => (live ? [liveStart.value, liveEnd.value] : [0, duration.value || 0])

const playedPct = computed(() => {
  const [from, to] = seekRange()
  return to > from ? Math.min(100, ((time.value - from) / (to - from)) * 100) : 0
})

function goLive() {
  const v = videoEl.value
  if (!v) return
  v.currentTime = hls?.liveSyncPosition || Math.max(liveStart.value, liveEnd.value - 6)
  v.play().catch(() => {})
}

function onSeekPointer(e) {
  const bar = e.currentTarget
  const rect = bar.getBoundingClientRect()
  const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
  const [from, to] = seekRange()
  const position = from + ratio * (to - from)
  const preview = previewEl.value

  if (e.type === 'click') {
    const v = videoEl.value
    if (v && to > from) {
      v.currentTime = position
      syncAudio(true)
    }
  } else if (e.type === 'mousemove') {
    hoverPct.value = ratio * 100
    if (preview && !hlsActive.value && url.src && !live) {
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

const mini = ref(!props.floating && loadString('size-mode') === '1')
function toggleMini() {
  if (props.floating) return
  mini.value = !mini.value
  save('size-mode', mini.value ? '1' : '0')
}

function onDownloadChange(e) {
  emit('download', e.target.value)
  e.target.selectedIndex = 0
}

/* ------------------------------------------------------------------ *
 *  A short message over the video (screenshot saved, clip saved...)
 * ------------------------------------------------------------------ */
const notice = ref(null) // { text, file }
let noticeTimer = 0
const showFile = (file) => window.api.showInFolder(file)
function notify(text, file = '') {
  notice.value = { text, file }
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => (notice.value = null), 6000)
}
const errText = (e) =>
  String(e?.message || e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')

/* ------------------------------------------------------------------ *
 *  Speed
 * ------------------------------------------------------------------ */
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2]
const speed = ref(1)
function setSpeed(value) {
  speed.value = value
  if (videoEl.value) videoEl.value.playbackRate = value
  syncAudio(true)
}

function seekBy(seconds) {
  const v = videoEl.value
  if (!v) return
  const [from, to] = seekRange()
  v.currentTime = Math.min(Math.max(from, v.currentTime + seconds), to || v.currentTime + seconds)
  syncAudio(true)
}

/* ------------------------------------------------------------------ *
 *  Screenshot: the frame on screen, full size, into Pictures\Media Player
 * ------------------------------------------------------------------ */
async function screenshot() {
  try {
    const bytes = await frameOfVideo(videoEl.value, true)
    notify('Скриншот сохранён', await window.api.saveCapture(bytes, props.source.title))
  } catch (e) {
    notify('Скриншот не получился: ' + errText(e))
  }
}

/* ------------------------------------------------------------------ *
 *  A clip: MP4 or GIF of a few seconds from here (live: of what comes next)
 * ------------------------------------------------------------------ */
const clipOpen = ref(false)
const clipLength = ref(10)
const clipFormat = ref('mp4')
const clipBusy = ref(false)
// 'quick': N seconds from here; 'range': trim from a start mark to an end mark
const clipMode = ref('quick')
const trimStart = ref(null)
const trimEnd = ref(null)
const trimLength = computed(() =>
  trimStart.value != null && trimEnd.value != null ? trimEnd.value - trimStart.value : 0
)
const trimLimit = computed(() => (clipFormat.value === 'gif' ? 30 : 1200))
const trimError = computed(() => {
  if (clipMode.value !== 'range') return ''
  if (trimStart.value == null || trimEnd.value == null) return 'Отметь начало и конец'
  if (trimLength.value < 1) return 'Конец должен быть позже начала'
  if (trimLength.value > trimLimit.value) {
    return clipFormat.value === 'gif' ? 'GIF — не длиннее 30 секунд' : 'Не длиннее 20 минут'
  }
  return ''
})
// the marks are shown on the seek bar while the panel is open
const pctOf = (t) => {
  const [from, to] = seekRange()
  return to > from ? Math.min(100, Math.max(0, ((t - from) / (to - from)) * 100)) : 0
}
function markTrim(which) {
  const t = videoEl.value?.currentTime || 0
  if (which === 'start') {
    trimStart.value = t
    if (trimEnd.value != null && trimEnd.value <= t) trimEnd.value = null
  } else {
    trimEnd.value = t
    if (trimStart.value != null && trimStart.value >= t) trimStart.value = null
  }
}
function previewTrim() {
  const v = videoEl.value
  if (!v || trimStart.value == null) return
  v.currentTime = trimStart.value
  v.play().catch(() => {})
}
async function saveClip() {
  if (trimError.value) return
  const range = clipMode.value === 'range' && !live
  const start = range ? trimStart.value : live ? 0 : time.value
  const length = range ? trimLength.value : clipLength.value
  clipBusy.value = true
  clipOpen.value = false
  notify(
    (live
      ? `Записываю ${length} с эфира…`
      : `Сохраняю ${fmtTime(start)}–${fmtTime(start + length)}…`) + ' Ход — внизу слева'
  )
  try {
    const file = await window.api.saveClip({
      video: url.src,
      audio: url.audio,
      start,
      duration: length,
      format: clipFormat.value,
      title: props.source.title,
      live,
      referrer: props.source.referrer || '',
      userAgent: props.source.userAgent || ''
    })
    const done = { gif: 'GIF сохранён', mp3: 'Звук сохранён в «Музыка»' }
    notify(done[clipFormat.value] || 'Фрагмент сохранён', file)
  } catch (e) {
    notify('Фрагмент не сохранился: ' + errText(e))
  } finally {
    clipBusy.value = false
  }
}

/* ------------------------------------------------------------------ *
 *  Subtitles (with YouTube's machine translation into Russian)
 * ------------------------------------------------------------------ */
const subTracks = (props.source.subtitles || []).map((t) => ({ ...t, label: trackLabel(t) }))
const subsOpen = ref(false)
const subsLang = ref('')
const cues = ref([])
const subText = computed(() => (cues.value.length ? cueAt(cues.value, time.value) : ''))
async function selectSubs(track) {
  subsOpen.value = false
  subsLang.value = track?.lang || ''
  save('subs-lang', subsLang.value)
  cues.value = []
  if (!track) return
  try {
    cues.value = parseSubtitles(await window.api.subtitles(track.url), track.ext)
    if (!cues.value.length) notify('В этих субтитрах нет текста')
  } catch (e) {
    notify('Субтитры не загрузились: ' + errText(e))
  }
}
// the language picked last time is turned on again when the video has it
function restoreSubs() {
  const wanted = loadString('subs-lang')
  const track = wanted && subTracks.find((t) => t.lang === wanted)
  if (track) selectSubs(track)
}

/* ------------------------------------------------------------------ *
 *  Recording a TV broadcast (runs in the main process, see extras.js)
 * ------------------------------------------------------------------ */
const { recordings, start: startRec, stop: stopRec } = useRecordings()
const recording = computed(() =>
  recordings.value.find((r) => r.url === url.src && r.state === 'recording')
)
const now = ref(Date.now())
let clock = 0
watch(
  recording,
  (r) => {
    clearInterval(clock)
    if (r) clock = setInterval(() => (now.value = Date.now()), 1000)
  },
  { immediate: true }
)
const recTime = computed(() =>
  recording.value ? fmtTime((now.value - recording.value.startedAt) / 1000) : ''
)
async function toggleRecording() {
  try {
    if (recording.value) {
      await stopRec(recording.value.id)
      notify('Запись остановлена, сохраняю файл…')
    } else {
      await startRec({
        url: url.src,
        title: props.source.title,
        referrer: props.source.referrer || '',
        userAgent: props.source.userAgent || ''
      })
      notify('Идёт запись эфира. Файл появится в папке «Видео\\Media Player»')
    }
  } catch (e) {
    notify('Запись не началась: ' + errText(e))
  }
}
// the file of a finished recording can be opened from the message
watch(
  () => recordings.value.find((r) => r.url === url.src && r.state === 'done'),
  (r, before) => {
    if (r && r !== before) notify('Запись сохранена', r.file)
  }
)

/* ------------------------------------------------------------------ *
 *  TV guide: what is on now and what comes next
 * ------------------------------------------------------------------ */
const guide = ref([])
const guideNow = ref(Date.now())
let guideClock = 0
async function loadGuide() {
  if (!live || !props.source.epg) return
  try {
    guide.value = (await window.api.tvGuide({ ...props.source.epg })) || []
  } catch (e) {
    console.warn('tv guide:', errText(e))
  }
}
const onAir = computed(
  () => guide.value.find((p) => p.start <= guideNow.value && p.stop > guideNow.value) || null
)
const upNext = computed(
  () => guide.value.find((p) => p.start >= (onAir.value?.stop ?? guideNow.value)) || null
)
const hhmm = (ms) => new Date(ms).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })

/* ------------------------------------------------------------------ *
 *  Media keys and Windows' media overlay (title, cover, play/pause/next)
 * ------------------------------------------------------------------ */
const media = typeof navigator !== 'undefined' && 'mediaSession' in navigator
const MEDIA_ACTIONS = [
  'play',
  'pause',
  'previoustrack',
  'nexttrack',
  'seekbackward',
  'seekforward',
  'seekto'
]
function setupMediaSession() {
  if (!media) return
  navigator.mediaSession.metadata = new window.MediaMetadata({
    title: props.source.title || 'Media Player',
    artist: live ? 'ТВ в прямом эфире' : 'Media Player',
    artwork: props.source.poster ? [{ src: props.source.poster, sizes: '480x360' }] : []
  })
  const handlers = {
    play: () => !isPlay.value && togglePlay(),
    pause: () => isPlay.value && togglePlay(),
    previoustrack: () => emit('prev'),
    nexttrack: () => emit('next'),
    seekbackward: () => seekBy(-10),
    seekforward: () => seekBy(10),
    seekto: (d) => {
      if (videoEl.value && Number.isFinite(d.seekTime)) videoEl.value.currentTime = d.seekTime
    }
  }
  for (const action of MEDIA_ACTIONS) {
    try {
      navigator.mediaSession.setActionHandler(action, handlers[action])
    } catch {
      // not supported here
    }
  }
}
let positionAt = 0
function updatePositionState(v) {
  if (!media || live || !Number.isFinite(v.duration) || Date.now() - positionAt < 1000) return
  positionAt = Date.now()
  try {
    navigator.mediaSession.setPositionState({
      duration: v.duration,
      position: Math.min(v.currentTime, v.duration),
      playbackRate: v.playbackRate || 1
    })
  } catch {
    // a moment where the numbers do not add up yet
  }
}
watch(
  isPlay,
  (v) => {
    if (media) navigator.mediaSession.playbackState = v ? 'playing' : 'paused'
  },
  { immediate: true }
)

/* ------------------------------------------------------------------ *
 *  Keyboard: Space / K play-pause, ← → 5 s, J L 10 s, ↑ ↓ volume, M mute
 * ------------------------------------------------------------------ */
function onKey(e) {
  const tag = document.activeElement?.tagName || ''
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || e.ctrlKey || e.metaKey || e.altKey) return
  if (document.querySelector('.backdrop, .modal-backdrop')) return // a dialog is open
  const key = e.key.toLowerCase()
  const actions = {
    ' ': togglePlay,
    k: togglePlay,
    arrowleft: () => seekBy(-5),
    arrowright: () => seekBy(5),
    j: () => seekBy(-10),
    l: () => seekBy(10),
    arrowup: () => setVolume(volume.value + 0.05),
    arrowdown: () => setVolume(volume.value - 0.05),
    m: toggleMute
  }
  if (!actions[key]) return
  e.preventDefault()
  actions[key]()
  pokeControls()
}
function setVolume(v) {
  volume.value = Math.min(1, Math.max(0, v))
  muted.value = false
  applyVolume()
}

onMounted(() => {
  if (live) {
    startTimer = setTimeout(() => {
      if (liveStarted || errorMsg.value) return
      errorMsg.value = SLOW_START
      emit('stream-state', false)
    }, 25000)
  }
  attachSource()
  applyVolume()
  routeAudio(soundEl())
  startEq()
  pokeControls()
  syncAudio(true)
  setupMediaSession()
  restoreSubs()
  loadGuide()
  guideClock = setInterval(() => (guideNow.value = Date.now()), 30000)
  window.addEventListener('keydown', onKey)
})

onBeforeUnmount(() => {
  clearTimeout(idleTimer)
  clearTimeout(startTimer)
  clearTimeout(stallTimer)
  clearTimeout(capTimer)
  clearTimeout(noticeTimer)
  clearInterval(clock)
  clearInterval(guideClock)
  window.removeEventListener('keydown', onKey)
  if (media) {
    for (const action of MEDIA_ACTIONS) {
      try {
        navigator.mediaSession.setActionHandler(action, null)
      } catch {
        // not supported here
      }
    }
    navigator.mediaSession.metadata = null
  }
  destroyHls()
  audioEl.value?.pause()
  videoEl.value?.pause()
})

// the picture on screen now (JPEG bytes), for "what film is this?"
defineExpose({
  togglePlay,
  seekBy,
  captureFrame: () => frameOfVideo(videoEl.value),
  currentTime: () => videoEl.value?.currentTime || 0,
  setVolume: (v) => setVolume(v),
  volume: () => volume.value
})
</script>

<template>
  <div
    ref="playerEl"
    class="player"
    :class="{
      mini,
      floating,
      'eq-on': eq.style !== 'off' && hasSeek,
      idle: !controlsShown && isPlay && !clipOpen && !subsOpen && !eqOpen
    }"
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

    <canvas ref="eqCanvas" class="player-eq" :hidden="eq.style === 'off' || floating"></canvas>

    <div v-if="subText" class="player-subs">
      <span>{{ subText }}</span>
    </div>

    <transition name="notice">
      <div v-if="notice" class="player-notice" @click.stop>
        <span>{{ notice.text }}</span>
        <button v-if="notice.file" @click.stop="showFile(notice.file)">Показать</button>
      </div>
    </transition>

    <div v-if="errorMsg" class="player-error">
      <svg-icon
        type="mdi"
        width="30"
        height="30"
        fill="currentColor"
        :path="mdiAlertCircleOutline"
      />
      <span>{{ errorMsg }}</span>
      <button v-if="live" class="player-error-next" @click.stop="emit('next')">
        Следующий канал
      </button>
    </div>

    <!-- click surface -->
    <div class="player-tap" @click="togglePlay" @dblclick.stop="toggleMini"></div>

    <button v-if="!isPlay && !errorMsg" class="player-bigplay" @click.stop="togglePlay">
      <svg-icon type="mdi" width="42" height="42" fill="currentColor" :path="mdiPlay" />
    </button>

    <div
      v-if="isBuffering && !errorMsg"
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
      <div class="player-heading">
        <span class="player-title" :title="source.title">{{ source.title }}</span>
        <div v-if="onAir" class="player-epg">
          Сейчас: <b>{{ onAir.title }}</b> до {{ hhmm(onAir.stop) }}
          <span v-if="upNext" class="dim"
            >· Далее в {{ hhmm(upNext.start) }}: {{ upNext.title }}</span
          >
        </div>
      </div>
      <div class="player-top-btns">
        <button
          v-if="!floating"
          class="pbtn"
          title="Какой это фильм? (по кадру)"
          @click.stop="emit('find-movie')"
        >
          <svg-icon
            type="mdi"
            width="20"
            height="20"
            fill="currentColor"
            :path="mdiMovieSearchOutline"
          />
        </button>
        <button v-if="!floating" class="pbtn" title="Скриншот кадра" @click.stop="screenshot">
          <svg-icon
            type="mdi"
            width="20"
            height="20"
            fill="currentColor"
            :path="mdiCameraOutline"
          />
        </button>
        <div v-if="!floating" class="player-clip" @click.stop>
          <button
            class="pbtn"
            :class="{ on: clipOpen }"
            :disabled="clipBusy"
            title="Обрезать и сохранить (MP4, GIF, MP3)"
            @click.stop="clipOpen = !clipOpen"
          >
            <svg-icon type="mdi" width="20" height="20" fill="currentColor" :path="mdiContentCut" />
          </button>
          <div v-if="clipOpen" class="clip-panel">
            <div class="q-title">{{ live ? 'Записать с эфира' : 'Обрезать и сохранить' }}</div>
            <div v-if="!live" class="clip-tabs">
              <button :class="{ active: clipMode === 'quick' }" @click.stop="clipMode = 'quick'">
                С этого места
              </button>
              <button :class="{ active: clipMode === 'range' }" @click.stop="clipMode = 'range'">
                Отрезок
              </button>
            </div>
            <div v-if="clipMode === 'range' && !live" class="trim">
              <div class="trim-row">
                <span>Начало</span>
                <b>{{ trimStart != null ? fmtTime(trimStart) : '—' }}</b>
                <button class="clip-chip" @click.stop="markTrim('start')">Отсюда</button>
              </div>
              <div class="trim-row">
                <span>Конец</span>
                <b>{{ trimEnd != null ? fmtTime(trimEnd) : '—' }}</b>
                <button class="clip-chip" @click.stop="markTrim('end')">Отсюда</button>
              </div>
              <div class="trim-info">
                <template v-if="trimError">{{ trimError }}</template>
                <template v-else>
                  Длина {{ fmtTime(trimLength) }}
                  <button class="link" @click.stop="previewTrim">▶ посмотреть</button>
                </template>
              </div>
            </div>
            <div v-else class="clip-row">
              <button
                v-for="n in [5, 10, 15, 30]"
                :key="n"
                class="clip-chip"
                :class="{ active: clipLength === n }"
                @click.stop="clipLength = n"
              >
                {{ n }} с
              </button>
            </div>
            <div class="clip-row">
              <button
                class="clip-chip"
                :class="{ active: clipFormat === 'mp4' }"
                @click.stop="clipFormat = 'mp4'"
              >
                Видео MP4
              </button>
              <button
                class="clip-chip"
                :class="{ active: clipFormat === 'gif' }"
                @click.stop="clipFormat = 'gif'"
              >
                GIF
              </button>
              <button
                class="clip-chip"
                :class="{ active: clipFormat === 'mp3' }"
                @click.stop="clipFormat = 'mp3'"
              >
                Звук MP3
              </button>
            </div>
            <button class="clip-save" :disabled="!!trimError" @click.stop="saveClip">
              Сохранить
            </button>
          </div>
        </div>
        <button
          v-if="!floating"
          class="pbtn"
          title="Плавающее окно поверх всех окон"
          @click.stop="emit('float', videoEl?.currentTime || 0)"
        >
          <svg-icon
            type="mdi"
            width="20"
            height="20"
            fill="currentColor"
            :path="mdiPictureInPictureBottomRight"
          />
        </button>
        <button
          v-else
          class="pbtn"
          title="Вернуть в приложение"
          @click.stop="emit('back', videoEl?.currentTime || 0)"
        >
          <svg-icon
            type="mdi"
            width="20"
            height="20"
            fill="currentColor"
            :path="mdiArrowExpandAll"
          />
        </button>
        <div v-if="!floating" class="player-clip" @click.stop>
          <button
            class="pbtn"
            :class="{ on: eqOpen || eqActive }"
            title="Эквалайзер"
            @click.stop="eqOpen = !eqOpen"
          >
            <svg-icon
              type="mdi"
              width="20"
              height="20"
              fill="currentColor"
              :path="eqActive || eq.style !== 'off' ? mdiEqualizer : mdiEqualizerOutline"
            />
          </button>
          <EqPanel v-if="eqOpen" :key="String(mini)" :dock-to="mini ? playerEl : null" />
        </div>
        <button
          v-if="!floating"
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

        <template v-if="live">
          <span v-if="atLive" class="player-live"><i></i>В ЭФИРЕ</span>
          <button
            v-else
            class="player-live behind"
            title="Вернуться в прямой эфир"
            @click.stop="goLive"
          >
            −{{ fmtTime(behindLive) }} · В эфир
          </button>
          <button
            v-if="!floating"
            class="pbtn rec"
            :class="{ on: recording }"
            :title="recording ? 'Остановить запись' : 'Записать эфир в файл'"
            @click.stop="toggleRecording"
          >
            <svg-icon
              type="mdi"
              width="22"
              height="22"
              fill="currentColor"
              :path="recording ? mdiStop : mdiRecordRec"
            />
            <span v-if="recording" class="rec-time">{{ recTime }}</span>
          </button>
        </template>
        <span v-else class="player-time">
          {{ fmtTime(time) }} <span class="dim">/ {{ fmtTime(duration) }}</span>
        </span>

        <span class="player-spacer"></span>

        <!-- subtitles -->
        <div v-if="subTracks.length" class="player-quality" @click.stop>
          <button
            class="pbtn"
            :class="{ on: subsLang }"
            title="Субтитры"
            @click.stop="subsOpen = !subsOpen"
          >
            <svg-icon
              type="mdi"
              width="22"
              height="22"
              fill="currentColor"
              :path="subsLang ? mdiClosedCaption : mdiClosedCaptionOutline"
            />
          </button>
          <div v-if="subsOpen" class="q-menu">
            <div class="q-title">Субтитры</div>
            <button class="q-item" :class="{ active: !subsLang }" @click.stop="selectSubs(null)">
              <span class="q-check">{{ !subsLang ? '✓' : '' }}</span>
              <span class="q-label">Выключены</span>
            </button>
            <button
              v-for="t in subTracks"
              :key="t.lang + t.auto"
              class="q-item"
              :class="{ active: subsLang === t.lang }"
              @click.stop="selectSubs(t)"
            >
              <span class="q-check">{{ subsLang === t.lang ? '✓' : '' }}</span>
              <span class="q-label">{{ t.label }}</span>
            </button>
          </div>
        </div>

        <!-- quality and speed, like YouTube's gear menu -->
        <div v-if="qualityOptions.length || !live" class="player-quality" @click.stop>
          <button
            class="pbtn q-btn"
            title="Качество"
            @click.stop="qualityMenuOpen = !qualityMenuOpen"
          >
            <svg-icon type="mdi" width="22" height="22" fill="currentColor" :path="mdiCog" />
            <span v-if="currentHeight >= 720" class="q-hd">HD</span>
          </button>
          <div v-if="qualityMenuOpen" class="q-menu">
            <template v-if="!live">
              <div class="q-title">Скорость</div>
              <div class="speed-row">
                <button
                  v-for="sp in SPEEDS"
                  :key="sp"
                  class="clip-chip"
                  :class="{ active: speed === sp }"
                  @click.stop="setSpeed(sp)"
                >
                  {{ sp === 1 ? 'Обычная' : sp + '×' }}
                </button>
              </div>
            </template>
            <div v-if="qualityOptions.length" class="q-title">Качество</div>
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

        <div v-if="!live && !floating" class="player-dl">
          <svg-icon type="mdi" width="18" height="18" fill="currentColor" :path="mdiDownload" />
          <select @click.stop @change="onDownloadChange">
            <option value="" hidden>скачать</option>
            <option v-for="q in QUALITIES" :key="q" :value="q">{{ q }}p</option>
          </select>
        </div>

        <button v-if="!floating" class="pbtn" title="Размер" @click.stop="toggleMini">
          <svg-icon
            type="mdi"
            width="22"
            height="22"
            fill="currentColor"
            :path="mini ? mdiFullscreen : mdiFullscreenExit"
          />
        </button>
      </div>
      <div
        v-if="!live || canRewind"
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
          <div
            v-if="clipOpen && clipMode === 'range' && trimStart != null"
            class="player-seek-trim"
            :style="{
              left: pctOf(trimStart) + '%',
              width: (trimEnd != null ? pctOf(trimEnd) - pctOf(trimStart) : 0.6) + '%'
            }"
          ></div>
          <div
            class="player-seek-fill"
            :style="{
              width: playedPct + '%',
              backgroundSize: (playedPct > 0 ? 10000 / playedPct : 100) + '% 100%'
            }"
          ></div>
          <div class="player-seek-knob" :style="{ left: playedPct + '%' }"></div>
        </div>
        <video
          ref="previewEl"
          class="player-preview"
          muted
          :src="hlsActive ? undefined : url.src || undefined"
        ></video>
      </div>
    </div>
  </div>
</template>

<style scoped>
.clip-tabs {
  display: flex;
  gap: 4px;
  margin: 8px 0 4px;
  padding: 3px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
}

.clip-tabs button {
  flex: 1;
  height: 26px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: rgba(255, 255, 255, 0.75);
  font: 600 12px/1 var(--font-sans);
  cursor: pointer;
}

.clip-tabs button.active {
  background: #fff;
  color: #0b0c10;
}

.trim {
  margin: 8px 0 4px;
}

.trim-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  color: rgba(255, 255, 255, 0.7);
  font-size: 12px;
}

.trim-row span {
  width: 52px;
}

.trim-row b {
  flex: 1;
  color: #fff;
  font: 600 13px/1 var(--font-mono);
}

.trim-info {
  margin-top: 2px;
  color: rgba(255, 255, 255, 0.6);
  font-size: 12px;
}

.trim-info .link {
  margin-left: 6px;
  border: none;
  background: none;
  color: var(--accent-text);
  font: 600 12px/1 var(--font-sans);
  cursor: pointer;
}

.clip-save:disabled {
  opacity: 0.45;
  cursor: default;
}

.player-seek-trim {
  position: absolute;
  top: -3px;
  bottom: -3px;
  z-index: 1;
  min-width: 3px;
  border-radius: 3px;
  background: rgba(255, 200, 60, 0.55);
  box-shadow: 0 0 0 1px rgba(255, 200, 60, 0.9);
  pointer-events: none;
}

.player-heading {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.player-epg {
  overflow: hidden;
  color: rgba(255, 255, 255, 0.85);
  font-size: 12px;
  text-overflow: ellipsis;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.7);
  white-space: nowrap;
}

.player-epg b {
  font-weight: 600;
}

.player-epg .dim {
  opacity: 0.7;
}

.player.mini .player-epg,
.player.floating .player-epg {
  display: none;
}

.player-subs {
  position: absolute;
  right: 0;
  bottom: 96px;
  left: 0;
  z-index: 6;
  display: flex;
  justify-content: center;
  padding: 0 8%;
  pointer-events: none;
  transition: bottom 0.25s ease;
}

.player.idle .player-subs {
  bottom: 40px;
}

.player-subs span {
  padding: 4px 12px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.72);
  color: #fff;
  font-size: clamp(14px, 2.2vw, 26px);
  line-height: 1.35;
  text-align: center;
  white-space: pre-line;
}

.player.mini .player-subs,
.player.floating .player-subs {
  bottom: 52px;
}

.player.mini .player-subs span,
.player.floating .player-subs span {
  font-size: 13px;
}

.player-notice {
  position: absolute;
  top: 64px;
  left: 50%;
  z-index: 9;
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: 80%;
  padding: 9px 10px 9px 16px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 999px;
  background: rgba(14, 15, 20, 0.88);
  backdrop-filter: blur(10px);
  color: #fff;
  font-size: 13px;
  transform: translateX(-50%);
}

.player-notice button {
  padding: 4px 12px;
  border: none;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font: 600 12px/1.4 var(--font-sans);
  cursor: pointer;
}

.notice-enter-active,
.notice-leave-active {
  transition:
    opacity 0.2s ease,
    transform 0.2s ease;
}

.notice-enter-from,
.notice-leave-to {
  opacity: 0;
  transform: translate(-50%, -6px);
}

.player-clip {
  position: relative;
}

.clip-panel {
  position: absolute;
  top: 44px;
  right: 0;
  z-index: 20;
  width: 250px;
  padding: 6px 10px 12px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: var(--r-md);
  background: rgba(20, 22, 28, 0.95);
  backdrop-filter: blur(16px);
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.6);
}

.clip-row,
.speed-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 8px 0 4px;
}

.speed-row {
  margin: 4px 10px 8px;
}

.clip-chip {
  padding: 5px 10px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 999px;
  background: transparent;
  color: #fff;
  font: 500 12px/1.2 var(--font-sans);
  cursor: pointer;
}

.clip-chip.active {
  border-color: transparent;
  background: var(--accent);
}

.clip-save {
  width: 100%;
  height: 34px;
  margin-top: 8px;
  border: none;
  border-radius: 999px;
  background: #fff;
  color: #0b0c10;
  font: 600 13px/1 var(--font-sans);
  cursor: pointer;
}

.player-live.behind {
  border: none;
  background: var(--accent);
  color: #fff;
  font-family: var(--font-sans);
  cursor: pointer;
}

.pbtn.rec {
  gap: 6px;
  margin-left: 6px;
}

.pbtn.rec.on {
  background: rgba(255, 77, 94, 0.22);
  color: #ff6b7d;
}

.rec-time {
  font: 600 12px/1 var(--font-mono);
}

/* the floating window: the top bar moves the window */
.player.floating .player-top {
  -webkit-app-region: drag;
  padding: 8px 10px;
}

.player.floating .player-top button {
  -webkit-app-region: no-drag;
}

.player.floating .player-title {
  font-size: 12px;
}

.player.floating .player-bottom {
  padding: 2px 10px 8px;
}

.player.floating .pbtn.play {
  width: 36px;
  height: 36px;
}

.player.floating .player-vol-range {
  display: none;
}

.player {
  position: fixed;
  inset: 0;
  z-index: 1000;
  overflow: hidden;
  background: #000;
  transition:
    inset 0.28s var(--ease),
    width 0.28s var(--ease),
    height 0.28s var(--ease),
    border-radius 0.28s var(--ease);
}

.player.mini {
  inset: auto 20px 20px auto;
  width: 400px;
  height: 235px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: var(--r-lg);
  box-shadow: 0 22px 60px rgba(0, 0, 0, 0.6);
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
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 2;
  width: 100%;
  height: 46%;
  max-height: 250px;
  pointer-events: none;
}

.player-tap {
  position: absolute;
  inset: 0;
  z-index: 3;
}

.player-scrim {
  position: absolute;
  right: 0;
  left: 0;
  z-index: 4;
  pointer-events: none;
  transition: opacity 0.25s ease;
}

.player-scrim.top {
  top: 0;
  height: 110px;
  background: linear-gradient(rgba(0, 0, 0, 0.72), transparent);
}

.player-scrim.bottom {
  bottom: 0;
  height: 190px;
  background: linear-gradient(transparent, rgba(0, 0, 0, 0.85));
}

.player-bigplay {
  position: absolute;
  top: 50%;
  left: 50%;
  z-index: 6;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 80px;
  height: 80px;
  padding-left: 4px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 50%;
  background: rgba(var(--accent-rgb), 0.9);
  box-shadow: 0 14px 44px rgba(var(--accent-rgb), 0.5);
  color: #fff;
  cursor: pointer;
  transform: translate(-50%, -50%);
  animation: bigplay 0.3s var(--ease);
  transition: filter 0.15s ease;
}

@keyframes bigplay {
  from {
    opacity: 0;
    transform: translate(-50%, -50%) scale(0.8);
  }
}

.player-bigplay:hover {
  filter: brightness(1.12);
}

.player-buffering {
  position: absolute;
  top: 50%;
  left: 50%;
  z-index: 6;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 64px;
  border-radius: 50%;
  background: rgba(10, 11, 14, 0.6);
  backdrop-filter: blur(8px);
  color: #fff;
  transform: translate(-50%, -50%);
  pointer-events: none;
}

.player-top {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  z-index: 7;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px 20px;
  color: #fff;
  transition: opacity 0.25s ease;
}

.player-title {
  flex: 1;
  overflow: hidden;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  text-overflow: ellipsis;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.7);
  white-space: nowrap;
}

.player-top-btns {
  display: flex;
  gap: 4px;
}

.player-bottom {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 7;
  padding: 6px 20px 2px;
  color: #fff;
  transition: opacity 0.25s ease;
}

.player-seek {
  position: relative;
  padding: 9px 0 13px;
  cursor: pointer;
  transition: opacity 0.25s ease;
}

/* with the visualizer on, the bar stays while the controls hide: the animation stands on it */
.player.idle.eq-on .player-bottom {
  opacity: 1;
}

.player.idle.eq-on .player-row {
  opacity: 0;
}

.player.idle.eq-on .player-seek {
  opacity: 0.85;
}

.player.idle.eq-on .player-seek-knob {
  display: none;
}

.player-row {
  transition: opacity 0.25s ease;
}

.player-seek-track {
  position: relative;
  height: 4px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.24);
  transition: height 0.12s ease;
}

.player-seek:hover .player-seek-track {
  height: 6px;
}

.player-seek-buffered,
.player-seek-hover,
.player-seek-fill {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  border-radius: 3px;
}

.player-seek-buffered {
  background: rgba(255, 255, 255, 0.36);
  transition: width 0.2s ease;
}

.player-seek-hover {
  background: rgba(255, 255, 255, 0.22);
}

.player-seek-fill {
  /* the equalizer's colours, spread over the whole bar (background-size is set inline) */
  background: linear-gradient(
    90deg,
    var(--eq-c0, var(--accent)),
    var(--eq-c1, var(--accent)),
    var(--eq-c2, var(--accent))
  );
  background-repeat: no-repeat;
  box-shadow: 0 0 12px var(--eq-c1, rgba(var(--accent-rgb), 0.7));
}

.player-seek-knob {
  position: absolute;
  top: 50%;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #fff;
  box-shadow:
    0 0 0 3px rgba(var(--accent-rgb), 0.55),
    0 2px 8px rgba(0, 0, 0, 0.5);
  opacity: 0;
  transform: translate(-50%, -50%) scale(0.6);
  transition:
    opacity 0.12s ease,
    transform 0.15s var(--ease);
}

.player-seek:hover .player-seek-knob {
  opacity: 1;
  transform: translate(-50%, -50%) scale(1);
}

.player-preview {
  position: absolute;
  bottom: 26px;
  left: 0;
  display: none;
  width: 160px;
  height: 90px;
  border: 2px solid rgba(255, 255, 255, 0.9);
  border-radius: 10px;
  background: #000;
  box-shadow: 0 8px 26px rgba(0, 0, 0, 0.6);
  object-fit: cover;
  pointer-events: none;
  transform: translateX(-50%);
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
  padding: 8px;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: #fff;
  cursor: pointer;
  opacity: 0.88;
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
  background: rgba(var(--accent-rgb), 0.25);
  color: #fff;
  opacity: 1;
}

.pbtn.play {
  width: 44px;
  height: 44px;
  margin: 0 4px;
  border-radius: 50%;
  background: #fff;
  color: #0b0c10;
  opacity: 1;
}

.pbtn.play:hover {
  background: #fff;
  transform: scale(1.07);
}

.player-vol {
  display: flex;
  align-items: center;
}

.player-vol-range {
  width: 0;
  height: 4px;
  accent-color: var(--accent);
  cursor: pointer;
  opacity: 0;
  transition:
    width 0.18s ease,
    opacity 0.18s ease;
}

.player-vol:hover .player-vol-range,
.player-vol-range:focus {
  width: 82px;
  margin: 0 8px 0 2px;
  opacity: 1;
}

.player-time {
  margin-left: 8px;
  font: 500 12px/1 var(--font-mono);
  white-space: nowrap;
}

.player-time .dim {
  opacity: 0.55;
}

.player-live {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  margin-left: 10px;
  padding: 4px 10px 4px 9px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  white-space: nowrap;
}

.player-live i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #ff4d5e;
  box-shadow: 0 0 0 0 rgba(255, 77, 94, 0.6);
  animation: live-ping 1.8s ease-out infinite;
}

@keyframes live-ping {
  to {
    box-shadow: 0 0 0 8px rgba(255, 77, 94, 0);
  }
}

.player-error {
  position: absolute;
  top: 50%;
  left: 50%;
  z-index: 8;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  width: min(420px, 80%);
  padding: 22px 24px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: var(--r-lg);
  background: rgba(14, 15, 20, 0.88);
  backdrop-filter: blur(12px);
  color: #fff;
  font-size: 14px;
  text-align: center;
  transform: translate(-50%, -50%);
}

.player-error svg {
  color: #ff6b7d;
}

.player-error-next {
  height: 34px;
  padding: 0 18px;
  border: none;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font: 600 13px/1 var(--font-sans);
  cursor: pointer;
}

.player-spacer {
  flex: 1;
}

.player-dl {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  margin: 0 4px;
  padding: 0 4px 0 10px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 999px;
  color: #fff;
  transition: background 0.15s ease;
}

.player-dl:hover {
  background: rgba(255, 255, 255, 0.12);
}

.player-dl select {
  padding: 4px 6px;
  border: none;
  outline: none;
  background: transparent;
  color: #fff;
  font: 500 12px/1 var(--font-sans);
  cursor: pointer;
  appearance: none;
}

.player-dl select option {
  background: #14161c;
  color: #eceef3;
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
  top: 2px;
  right: 0;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--accent);
  color: #fff;
  font-size: 8px;
  font-weight: 800;
  line-height: 12px;
}

.q-menu {
  position: absolute;
  right: 0;
  bottom: 48px;
  z-index: 20;
  min-width: 210px;
  padding: 6px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: var(--r-md);
  background: rgba(20, 22, 28, 0.94);
  backdrop-filter: blur(16px);
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.6);
  animation: menu-in 0.16s var(--ease);
}

@keyframes menu-in {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
}

.q-title {
  margin-bottom: 4px;
  padding: 8px 10px 8px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  color: rgba(255, 255, 255, 0.5);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.q-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: #fff;
  font: 400 14px/1.2 var(--font-sans);
  text-align: left;
  cursor: pointer;
}

.q-item:hover {
  background: rgba(255, 255, 255, 0.1);
}

.q-item.active {
  background: rgba(var(--accent-rgb), 0.2);
  color: #fff;
  font-weight: 600;
}

.q-check {
  width: 14px;
  color: var(--accent-text);
}

.q-label {
  flex: 1;
}

.q-hd-tag {
  padding: 0 5px;
  border-radius: 4px;
  background: var(--accent);
  color: #fff;
  font-size: 9px;
  font-weight: 800;
  line-height: 14px;
}

.player.mini .player-quality,
.player.mini .player-title,
.player.mini .player-vol,
.player.mini .player-dl,
.player.mini .player-time,
.player.mini .player-live,
.player.mini .player-error span,
.player.mini .player-scrim.bottom {
  display: none;
}

.player.mini .player-top {
  padding: 8px 10px;
}

.player.mini .player-bottom {
  padding: 2px 10px 0;
}

.player.mini .player-seek {
  padding: 9px 0 11px;
}

/* the visualizer's foot is the progress bar's line (its centre); it spans the whole player */
.player.eq-on .player-eq {
  bottom: 17px;
}

.player.mini.eq-on .player-eq {
  bottom: 13px;
}

.player.mini .player-row {
  gap: 0;
}

.player.mini .player-bigplay {
  width: 56px;
  height: 56px;
}
</style>

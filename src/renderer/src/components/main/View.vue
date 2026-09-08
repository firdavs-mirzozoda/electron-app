<script setup>
import { ref, reactive, onBeforeUnmount, nextTick, onMounted, onWatcherCleanup, watch, onUnmounted, computed } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import { mdiAccount, mdiMagnify, mdiToggleSwitch, mdiToggleSwitchOffOutline, mdiClose, mdiDownload, mdiPlay, mdiPause, mdiLoading, mdiSkipNext, mdiSkipPrevious, mdiCog, mdiPlus, mdiTrashCan, mdiPencil, mdiVolumeHigh, mdiVolumeMedium, mdiVolumeLow, mdiVolumeOff, mdiFullscreen, mdiFullscreenExit, mdiEqualizer, mdiEqualizerOutline } from '@mdi/js'
import Hls from 'hls.js'

const videoRef = ref(null)
let hls = null
const hlsActive = ref(false)

function isHlsUrl(u) {
    return typeof u === 'string' && (u.includes('.m3u8') || u.includes('/manifest/'))
}

// The <video> src is managed here imperatively, NOT via a :src binding — a Vue
// re-render would otherwise strip the blob URL hls.js sets on the element.
// Progressive mp4 (YouTube): set src directly. HLS (Rutube, VK, live): hls.js.
function attachSource() {
    const v = videoParams.value
    if (hls) { try { hls.destroy() } catch (e) { /* noop */ } hls = null }
    hlsActive.value = false
    if (!v) return

    if (!url.src) {
        try { v.removeAttribute('src'); v.load() } catch (e) { /* noop */ }
        return
    }

    // Chromium (hence Electron, every OS) has no native HLS — always use hls.js.
    if (isHlsUrl(url.src) && Hls.isSupported()) {
        hlsActive.value = true
        try { v.removeAttribute('src') } catch (e) { /* noop */ }
        // enableWorker:false — the renderer CSP (script-src 'self') blocks blob: workers.
        hls = new Hls({ enableWorker: false, lowLatencyMode: false })
        hls.loadSource(url.src)
        hls.attachMedia(v)
        hls.on(Hls.Events.MANIFEST_PARSED, () => v.play().catch(() => { /* noop */ }))
        hls.on(Hls.Events.ERROR, (_evt, data) => {
            if (!data || !data.fatal) return
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                console.warn('hls network error', data.details)
                hls.startLoad()
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                hls.recoverMediaError()
            } else {
                try { hls.destroy() } catch (e) { /* noop */ }
                hls = null
                hlsActive.value = false
                alert('Не удалось воспроизвести поток: ' + (data.details || 'HLS error'))
            }
        })
        return
    }

    // Progressive / native-HLS: point the element straight at the URL.
    v.src = url.src
    v.play().catch(() => { /* noop */ })
}

function onVideoError() {
    if (hlsActive.value || !url.src) return
    const err = videoParams.value && videoParams.value.error
    console.error('video error', err && err.code, err && err.message, url.src)
}

/* ------------------------------------------------------------------ *
 *  Volume
 * ------------------------------------------------------------------ */
const volume = ref(Math.min(1, Math.max(0, Number(localStorage.getItem('volume') ?? 1) || 1)))
const muted = ref(localStorage.getItem('muted') === '1')

// The element that actually carries sound: the separate <audio> for split
// streams, otherwise the <video> itself.
function soundEl() {
    return url.audio ? audioEl.value : videoParams.value
}

function applyVolume() {
    const el = soundEl()
    if (el) {
        el.volume = volume.value
        el.muted = muted.value
    }
    // the muted <video> of a split stream must stay muted regardless
    if (url.audio && videoParams.value) videoParams.value.muted = true
    try {
        localStorage.setItem('volume', String(volume.value))
        localStorage.setItem('muted', muted.value ? '1' : '0')
    } catch (e) { /* noop */ }
}

function toggleMute() {
    muted.value = !muted.value
    applyVolume()
}

const volIcon = computed(() => {
    if (muted.value || volume.value === 0) return mdiVolumeOff
    if (volume.value < 0.33) return mdiVolumeLow
    if (volume.value < 0.7) return mdiVolumeMedium
    return mdiVolumeHigh
})

/* ------------------------------------------------------------------ *
 *  Equalizer / audio visualiser
 * ------------------------------------------------------------------ */
const eqCanvas = ref(null)
const eqEnabled = ref(localStorage.getItem('eq-off') !== '1')
let audioCtx = null
let analyser = null
let mediaSrcNode = null
let routedEl = null
let eqData = null
let eqRAF = 0
let eqPeaks = null

// Route a media element's audio through an AnalyserNode (kept wired to the
// speakers). Cross-origin media without valid CORS produces silent (zero) data —
// drawEq() falls back to a decorative animation in that case.
function routeAudio(el) {
    if (!el) return
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return
    try {
        if (!audioCtx) {
            audioCtx = new Ctx()
            analyser = audioCtx.createAnalyser()
            analyser.fftSize = 512
            analyser.smoothingTimeConstant = 0.82
            analyser.connect(audioCtx.destination)
            eqData = new Uint8Array(analyser.frequencyBinCount)
        }
        if (routedEl !== el) {
            if (mediaSrcNode) { try { mediaSrcNode.disconnect() } catch (e) { /* noop */ } }
            mediaSrcNode = audioCtx.createMediaElementSource(el)
            mediaSrcNode.connect(analyser)
            routedEl = el
        }
        if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => { /* noop */ })
    } catch (e) {
        console.warn('audio routing failed:', e && e.message)
    }
}

function startEq() {
    if (eqRAF) return
    const loop = () => {
        eqRAF = requestAnimationFrame(loop)
        drawEq()
    }
    loop()
}

function stopEq() {
    cancelAnimationFrame(eqRAF)
    eqRAF = 0
}

function drawEq() {
    const c = eqCanvas.value
    if (!c) return
    const ctx = c.getContext('2d')
    const dpr = window.devicePixelRatio || 1
    const w = c.clientWidth
    const h = c.clientHeight
    if (!w || !h) return
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr)
        c.height = Math.round(h * dpr)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    if (!eqEnabled.value) return

    const BARS = Math.max(28, Math.min(72, Math.floor(w / 12)))
    if (!eqPeaks || eqPeaks.length !== BARS) eqPeaks = new Float32Array(BARS)

    let live = false
    if (analyser) {
        analyser.getByteFrequencyData(eqData)
        for (let i = 4; i < eqData.length; i += 8) { if (eqData[i]) { live = true; break } }
    }
    const t = performance.now() / 1000
    const gap = w / BARS
    for (let i = 0; i < BARS; i++) {
        let v
        if (live) {
            const idx = Math.floor(Math.pow(i / BARS, 1.45) * (eqData.length * 0.68)) + 1
            v = (eqData[idx] || 0) / 255
            v = Math.pow(v, 0.9)
        } else if (isPlay.value) {
            const a = Math.sin(t * 2.4 + i * 0.55)
            const b = Math.sin(t * 6.1 + i * 0.9)
            v = 0.10 + 0.34 * (a * a) + 0.18 * (b * b)
        } else {
            v = 0.025
        }
        // falling-peak smoothing
        eqPeaks[i] = v > eqPeaks[i] ? v : eqPeaks[i] * 0.92 + v * 0.08
        const bh = Math.max(2, eqPeaks[i] * h)
        const x = i * gap
        const grad = ctx.createLinearGradient(0, h, 0, h - bh)
        grad.addColorStop(0, 'rgba(56,189,248,0.10)')
        grad.addColorStop(0.55, 'rgba(56,189,248,0.55)')
        grad.addColorStop(1, 'rgba(129,236,255,0.95)')
        ctx.fillStyle = grad
        const bw = gap * 0.62
        ctx.fillRect(x + (gap - bw) / 2, h - bh, bw, bh)
    }
}

function toggleEq() {
    eqEnabled.value = !eqEnabled.value
    try { localStorage.setItem('eq-off', eqEnabled.value ? '0' : '1') } catch (e) { /* noop */ }
    if (eqEnabled.value) startEq()
}

/* controls auto-hide */
const controlsShown = ref(true)
let idleTimer = 0
function pokeControls() {
    controlsShown.value = true
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => { if (isPlay.value) controlsShown.value = false }, 2600)
}


const path = ref(mdiToggleSwitch)
const search = ref('')
const videos = ref([])
const videoSrc = ref('')
const showVideo = ref(false)
const isPlay = ref(false)
const isDark = ref(false)
const loading = ref(false)
const qualities = ref([
    '1080',
    '720',
    '480',
    '360',
    '144',
])
const videoParams = ref()
const audioEl = ref(null)

// url.id holds a fragment of the currently-playing video's URL; the template
// tests `video.id.includes(url.id)` to mark the active card, so it must start as
// something no real URL contains ('closed' is also what close() resets it to).
const url = reactive({
    src: '',
    id: 'closed',
    audio: '',
    title: ''
})

const searchlist = ref(JSON.parse(localStorage.getItem('searchList')) || [])

/* ------------------------------------------------------------------ *
 *  Site registry — which sites can be searched through the <webview>
 * ------------------------------------------------------------------ */

// Built-in default. Not stored in localStorage, always merged in first.
const YOUTUBE_SITE = {
    id: 'youtube',
    name: 'YouTube',
    builtin: true,
    homeUrl: 'https://www.youtube.com',
    zoom: 0.25,
    search: {
        mode: 'url', // 'url' = navigate to a search page; 'form' = type into a box
        urlTemplate: 'https://www.youtube.com/results?search_query={q}',
        inputSelector: 'input#search, input[name="search_query"]',
        submitSelector: 'button[aria-label="Search"], #search-icon-legacy, button.ytSearchboxComponentSearchButton'
    },
    scrape: {
        cardSelector: 'ytd-video-renderer',
        linkSelector: 'a#thumbnail',
        linkAttr: 'href',
        titleSelector: '#video-title',
        thumbSelector: 'img',
        thumbAttr: 'src',
        durationSelector: 'badge-shape[role="img"], .badge-shape-wiz__text, span.ytd-thumbnail-overlay-time-status-renderer',
        thumbFromLink: {
            pattern: '(?:v=|/shorts/|/embed/|youtu\\.be/)([a-zA-Z0-9_-]{11})',
            template: 'https://i.ytimg.com/vi/$1/hqdefault.jpg'
        },
        minResults: 9,
        scrollToLoad: true
    }
}

// Built-in default. Rutube exposes a clean JSON search API, so no DOM scraping.
const RUTUBE_SITE = {
    id: 'rutube',
    name: 'Rutube',
    builtin: true,
    homeUrl: 'https://rutube.ru',
    zoom: 0.25,
    search: {
        mode: 'api',
        apiUrl: 'https://rutube.ru/api/search/video/?query={q}&format=json',
        resultsPath: 'results',
        map: { id: 'video_url', title: 'title', img: 'thumbnail_url', duration: 'duration' }
    },
    scrape: {}
}

// Built-in. VK search needs a login, so the only unauthenticated-ish path is the
// official API — the user must paste their own access_token (vk.com/dev →
// Standalone app → Implicit Flow, scope=video) into this site's settings.
const VK_SITE = {
    id: 'vk',
    name: 'VK Видео',
    builtin: true,
    homeUrl: 'https://vkvideo.ru',
    zoom: 0.25,
    // Prefer VK's plain progressive muxed mp4 ladder (url1080..url360) — a single
    // file that plays directly, no HLS / split-audio. VK caps 1080p at a low
    // bitrate (~0.8 Mbps), so that is as sharp as VK stores it.
    ytdlpFormat: 'url1080/url720/url480/url360/b[height<=1080]/b',
    search: {
        mode: 'api',
        apiUrl: 'https://api.vk.com/method/video.search?q={q}&count=40&v=5.199&access_token=vk1.a.54Ko_klkRtxU7Fpl1vq5HfCsRktquvRcsCbYXy7Srj_o_ZWs-e9L4OrwihbYIUju0NVZRf65gSopHW8l-Oy9dhL0MwvD5zsPFpcDWjlp4zkk8RBw3SliYrkbCDEMBtCFWVnN-i3PMkTm_YUBUY0jAojc8W4cFQ4dziq29SblmV4_i4_Y72xp3W6OqoHLDQDO_CdFSoGwbRdWoZAYgoe1XQ',
        resultsPath: 'response.items',
        // VK API has no ready video URL — build the canonical one from the parts.
        map: { idTemplate: 'https://vkvideo.ru/video{owner_id}_{id}', title: 'title', img: 'image.0.url', duration: 'duration' }
    },
    scrape: {}
}

const BUILTIN_SITES = [YOUTUBE_SITE, RUTUBE_SITE, VK_SITE]
const BUILTIN_IDS = BUILTIN_SITES.map((s) => s.id)

const SITES_KEY = 'sites'
function loadUserSites() {
    try {
        const raw = JSON.parse(localStorage.getItem(SITES_KEY))
        return Array.isArray(raw) ? raw.filter((s) => s && s.id) : []
    } catch (e) {
        return []
    }
}

// userSites = the persisted list; a user entry whose id matches a built-in
// overrides that built-in (so built-ins can be tweaked and reset).
const userSites = ref(loadUserSites())
const sites = computed(() => {
    const merged = BUILTIN_SITES.map((b) => {
        const override = userSites.value.find((u) => u.id === b.id)
        return override ? { ...override, builtin: false } : b
    })
    for (const u of userSites.value) {
        if (!merged.some((m) => m.id === u.id)) merged.push(u)
    }
    return merged
})
const activeSiteId = ref(localStorage.getItem('activeSite') || 'youtube')
const activeSite = computed(
    () => sites.value.find((s) => s.id === activeSiteId.value) || sites.value[0]
)
watch(activeSiteId, (v) => {
    try { localStorage.setItem('activeSite', v) } catch (e) { /* noop */ }
})

function persistUserSites() {
    try {
        localStorage.setItem(SITES_KEY, JSON.stringify(userSites.value))
    } catch (e) { /* noop */ }
}

function canRemoveSite(site) {
    return !BUILTIN_IDS.includes(site.id) || userSites.value.some((u) => u.id === site.id)
}

function slugify(s) {
    return (
        String(s || '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/(^-|-$)/g, '') || 'site-' + Date.now()
    )
}

function getPath(obj, path) {
    if (!path) return obj
    return String(path)
        .split('.')
        .reduce((acc, key) => (acc == null ? acc : acc[key]), obj)
}

function fmtDuration(v) {
    if (v == null || v === '') return '-:--'
    if (typeof v === 'string' && !/^\d+$/.test(v.trim())) return v.trim()
    let s = Math.floor(Number(v))
    if (!isFinite(s) || s < 0) return '-:--'
    const h = Math.floor(s / 3600)
    s -= h * 3600
    const m = Math.floor(s / 60)
    s -= m * 60
    const pad = (n) => (n < 10 ? '0' + n : '' + n)
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

async function searchViaApi(site, query) {
    const cfg = site.search
    if (/PASTE_\w*TOKEN/.test(cfg.apiUrl)) {
        throw new Error('нужен access_token — вставь его в настройках сайта')
    }
    const apiUrl = cfg.apiUrl.replace('{q}', encodeURIComponent(query))
    // Routed through the main process — site APIs reject cross-site browser fetch.
    const json = await window.api.apiSearch(apiUrl)
    if (json && json.error) {
        throw new Error(json.error.error_msg || json.error.message || 'API error')
    }
    const arr = getPath(json, cfg.resultsPath)
    if (!Array.isArray(arr)) throw new Error('resultsPath не указывает на массив')
    const map = cfg.map || {}
    // idTemplate: "https://site/video{owner_id}_{id}" with {field} placeholders
    // filled from the item — for APIs that don't return a ready video URL.
    const itemId = (r) =>
        map.idTemplate
            ? map.idTemplate.replace(/\{([^}]+)\}/g, (_, k) => {
                  const v = getPath(r, k.trim())
                  return v == null ? '' : String(v)
              })
            : String(getPath(r, map.id) || '')
    return arr
        .map((r) => ({
            id: itemId(r),
            title: String(getPath(r, map.title) || '').trim(),
            img: String(getPath(r, map.img) || ''),
            durations: fmtDuration(map.duration ? getPath(r, map.duration) : '')
        }))
        .filter((v) => v.id && !/\{[^}]+\}/.test(v.id))
}

/* ------------------------------------------------------------------ *
 *  Generic <webview> scraping driven by a site config
 * ------------------------------------------------------------------ */

function navigateWebview(webview, targetUrl, zoom) {
    return new Promise((resolve) => {
        let settled = false
        const finish = () => {
            if (settled) return
            settled = true
            webview.removeEventListener('did-stop-loading', finish)
            try { webview.setZoomFactor(zoom || 0.25) } catch (e) { /* noop */ }
            // give a client-rendered page a moment to paint its results
            setTimeout(resolve, 400)
        }
        webview.addEventListener('did-stop-loading', finish)
        setTimeout(finish, 15000)
        try {
            let current = ''
            try { current = webview.getURL() } catch (e) { current = '' }
            if (current === targetUrl) webview.reload()
            else webview.src = targetUrl
        } catch (e) {
            webview.src = targetUrl
        }
    })
}

function buildSubmitScript(site, query) {
    return `
        (function () {
            var S = ${JSON.stringify(site.search || {})}
            var q = ${JSON.stringify(query)}
            var input = S.inputSelector ? document.querySelector(S.inputSelector) : null
            if (!input || input.type === 'file' || input.type === 'hidden') {
                input = Array.prototype.slice.call(document.querySelectorAll('input')).find(function (el) {
                    return el.type !== 'file' && el.type !== 'hidden' && !el.disabled && el.offsetParent !== null
                })
            }
            if (!input) return false
            input.focus()
            input.value = q
            input.dispatchEvent(new Event('input', { bubbles: true }))
            var btn = S.submitSelector ? document.querySelector(S.submitSelector) : null
            if (btn) btn.click()
            else input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, which: 13, bubbles: true }))
            return true
        })()
    `
}

function buildScrapeScript(site, opts) {
    const cfg = Object.assign({}, site.scrape, opts || {})
    return `
        (function () {
            var CFG = ${JSON.stringify(cfg)}
            return new Promise(function (resolve) {
                var done = false, obs = null, timer = null
                function finish(d) {
                    if (done) return
                    done = true
                    try { if (obs) obs.disconnect() } catch (e) {}
                    clearTimeout(timer)
                    resolve(Array.isArray(d) ? d : [])
                }
                function abs(u) { try { return new URL(u, location.href).href } catch (e) { return u || '' } }
                function txt(el) { return el ? (el.innerText || el.textContent || '').trim() : '' }
                function thumb(card) {
                    var img = CFG.thumbSelector ? card.querySelector(CFG.thumbSelector) : null
                    var src = ''
                    if (img) {
                        src = img.getAttribute(CFG.thumbAttr || 'src') || img.getAttribute('data-src') ||
                              img.getAttribute('data-thumb') || img.currentSrc || ''
                        if ((!src || src.indexOf('data:') === 0) && img.getAttribute('srcset')) {
                            src = img.getAttribute('srcset').split(',')[0].trim().split(' ')[0]
                        }
                    }
                    return src ? abs(src) : ''
                }
                function collect() {
                    var cards = Array.prototype.slice.call(document.querySelectorAll(CFG.cardSelector))
                    var seen = {}, out = []
                    for (var i = 0; i < cards.length; i++) {
                        var el = cards[i]
                        var a = CFG.linkSelector
                            ? el.querySelector(CFG.linkSelector)
                            : (el.matches('a') ? el : el.querySelector('a'))
                        var href = a ? abs(a.getAttribute(CFG.linkAttr || 'href') || a.href || '') : ''
                        if (!href || seen[href]) continue
                        seen[href] = 1
                        var img = thumb(el)
                        if (!img && CFG.thumbFromLink && CFG.thumbFromLink.pattern) {
                            try {
                                var m = href.match(new RegExp(CFG.thumbFromLink.pattern))
                                if (m) img = CFG.thumbFromLink.template.replace('$1', m[1])
                            } catch (e) {}
                        }
                        out.push({
                            id: href,
                            title: CFG.titleSelector ? txt(el.querySelector(CFG.titleSelector)) : txt(el).slice(0, 200),
                            img: img,
                            durations: CFG.durationSelector ? (txt(el.querySelector(CFG.durationSelector)) || '-:--') : '-:--'
                        })
                    }
                    return out
                }
                var need = CFG.minResults || 6
                if (CFG.append) {
                    if (document.scrollingElement) document.scrollingElement.scrollTop = document.scrollingElement.scrollHeight
                    timer = setTimeout(function () { finish(collect()) }, 2500)
                    return
                }
                if (document.querySelectorAll(CFG.cardSelector).length >= need) { finish(collect()); return }
                obs = new MutationObserver(function () {
                    if (document.querySelectorAll(CFG.cardSelector).length >= need) finish(collect())
                    else if (CFG.scrollToLoad && document.scrollingElement) {
                        document.scrollingElement.scrollTop = document.scrollingElement.scrollHeight
                    }
                })
                if (document.body) obs.observe(document.body, { childList: true, subtree: true })
                timer = setTimeout(function () { finish(collect()) }, 9000)
            })
        })()
    `
}

async function scrapeSite(site, query, opts) {
    const cfg = site.search || {}

    if (cfg.mode === 'api') {
        if (opts && opts.append) return [] // API mode: single page for now
        return await searchViaApi(site, query)
    }

    const webview = document.querySelector('#webview')
    if (!webview) return []
    if (!opts || !opts.append) {
        const target =
            cfg.mode === 'url' && cfg.urlTemplate
                ? cfg.urlTemplate.replace('{q}', encodeURIComponent(query))
                : site.homeUrl || 'about:blank'
        await navigateWebview(webview, target, site.zoom)
        if (cfg.mode !== 'url') {
            try {
                await webview.executeJavaScript(buildSubmitScript(site, query))
            } catch (e) {
                console.error('submit failed', e)
            }
        }
    }
    return await webview.executeJavaScript(buildScrapeScript(site, opts))
}

const lastQuery = ref('')
const loadingMore = ref(false)

async function handleSearch(e) {
    if (e.type === 'scroll') {
        const el = e.target
        if (!el || el.scrollTop + el.clientHeight < el.scrollHeight - 60) return
        if (loading.value || loadingMore.value || !videos.value.length || !lastQuery.value) return
        loadingMore.value = true
        try {
            const more = await scrapeSite(activeSite.value, lastQuery.value, { append: true })
            for (const m of more) {
                if (!videos.value.some((v) => v.id === m.id)) videos.value.push(m)
            }
        } catch (err) {
            console.error('scroll load failed:', err)
        } finally {
            loadingMore.value = false
        }
        return
    }

    const q = search.value.trim()
    if (!q) return
    if (!searchlist.value.includes(q)) {
        searchlist.value.push(q)
        try { localStorage.setItem('searchList', JSON.stringify(searchlist.value)) } catch (er) { /* noop */ }
    }
    lastQuery.value = q
    close()
    videos.value = []
    loading.value = true
    try {
        videos.value = await scrapeSite(activeSite.value, q)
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

/* ------------------------------------------------------------------ *
 *  Settings modal — add / edit / test sites
 * ------------------------------------------------------------------ */

const showSettings = ref(false)
const editing = ref(null)
const testing = ref(false)
const testResult = ref(null)

function blankSite() {
    return {
        id: '',
        name: '',
        homeUrl: '',
        zoom: 0.25,
        ytdlpFormat: '',
        search: {
            mode: 'url',
            urlTemplate: '',
            inputSelector: '',
            submitSelector: '',
            apiUrl: '',
            resultsPath: 'results',
            map: { id: '', idTemplate: '', title: '', img: '', duration: '' }
        },
        scrape: {
            cardSelector: '',
            linkSelector: 'a',
            linkAttr: 'href',
            titleSelector: '',
            thumbSelector: 'img',
            thumbAttr: 'src',
            durationSelector: '',
            minResults: 8,
            scrollToLoad: true
        }
    }
}

function openAddSite() {
    editing.value = blankSite()
    testResult.value = null
}

function openEditSite(site) {
    // Merge onto a blank so every form field is defined even for old configs.
    const base = blankSite()
    const src = JSON.parse(JSON.stringify(site))
    editing.value = {
        ...base,
        ...src,
        search: { ...base.search, ...src.search, map: { ...base.search.map, ...(src.search && src.search.map) } },
        scrape: { ...base.scrape, ...src.scrape }
    }
    testResult.value = null
}

function cancelEdit() {
    editing.value = null
    testResult.value = null
}

function saveSite() {
    const d = editing.value
    if (!d.name.trim() || !d.homeUrl.trim()) {
        alert('Заполни: Название и URL сайта')
        return
    }
    if (d.search.mode === 'api') {
        const m = d.search.map || {}
        if (!d.search.apiUrl.includes('{q}') || (!(m.id || '').trim() && !(m.idTemplate || '').trim())) {
            alert('Для API: нужен URL с {q} и поле «id» или «id-шаблон»')
            return
        }
    } else if (!(d.scrape.cardSelector || '').trim()) {
        alert('Укажи «Селектор карточки»')
        return
    }
    if (d.search.mode === 'url' && !d.search.urlTemplate.includes('{q}')) {
        alert('В «URL поиска» должен быть плейсхолдер {q}')
        return
    }
    if (!d.id) d.id = slugify(d.name)
    delete d.builtin
    const idx = userSites.value.findIndex((s) => s.id === d.id)
    if (idx >= 0) userSites.value.splice(idx, 1, d)
    else userSites.value.push(d)
    persistUserSites()
    activeSiteId.value = d.id
    editing.value = null
    testResult.value = null
}

function deleteSite(site) {
    if (!canRemoveSite(site)) return
    const isBuiltin = BUILTIN_IDS.includes(site.id)
    if (!confirm(isBuiltin ? 'Сбросить «' + site.name + '» к настройкам по умолчанию?' : 'Удалить «' + site.name + '»?')) return
    userSites.value = userSites.value.filter((s) => s.id !== site.id)
    persistUserSites()
    if (activeSiteId.value === site.id && !sites.value.some((s) => s.id === site.id)) {
        activeSiteId.value = 'youtube'
    }
}

async function testSite() {
    if (!editing.value) return
    testing.value = true
    testResult.value = null
    try {
        const q = search.value.trim() || 'test'
        const res = await scrapeSite(editing.value, q)
        testResult.value = { count: res.length, sample: res.slice(0, 3) }
    } catch (err) {
        testResult.value = { error: String(err?.message || err) }
    } finally {
        testing.value = false
    }
}






const score = ref(0)
async function getVideo(item) {
    if (!item || !item.id) return
    const start = item.id.indexOf('/')
    const end = item.id.indexOf('&')
    score.value = videos.value.findIndex(v => v.id == item.id)
    const id = end === -1 ? item.id.slice(start + 1) : item.id.slice(start + 1, end)
    loading.value = true
    showVideo.value = false

    let source
    try {
        source = await window.api.getStream(item.id, activeSite.value?.ytdlpFormat)
    } catch (e) {
        source = { success: false, error: 'Не удалось получить видео', detailing: String(e?.message || e) }
    }
    loading.value = false

    if (!source || source.success === false || !source.video) {
        showVideo.value = false
        isPlay.value = false
        alert(source?.detailing || source?.error || 'Видео недоступно для воспроизведения')
        return
    }

    console.info('[stream]', isHlsUrl(source.video) ? 'HLS' : 'progressive',
        source.audio ? '(video+audio)' : '', source.video)

    // Switch sources together. When showVideo flips to true the <video> mounts
    // with autoplay and its @play handler starts and syncs the <audio> track.
    url.id = id
    url.title = item.title || ''
    url.audio = source.audio || ''
    url.src = source.video

    isPlay.value = true
    showVideo.value = true
    controlsShown.value = true
    await nextTick()
    attachSource()
    applyVolume()
    routeAudio(soundEl())
    startEq()
    pokeControls()
    syncAudio(true)
  }

function playNext() {
    const i = videos.value.findIndex((v) => url.id && url.id !== 'closed' && v.id.includes(url.id))
    if (i > -1 && i < videos.value.length - 1) getVideo(videos.value[i + 1])
}
function playPrev() {
    const i = videos.value.findIndex((v) => url.id && url.id !== 'closed' && v.id.includes(url.id))
    if (i > 0) getVideo(videos.value[i - 1])
}

// Keep the separate audio track (when the stream is split video + audio) glued
// to the <video> element that drives playback.
function syncAudio(force) {
    const v = videoParams.value
    const a = audioEl.value
    if (!v || !a || !url.audio) return
    if (a.playbackRate !== v.playbackRate) a.playbackRate = v.playbackRate
    if (v.paused && !a.paused) a.pause()
    // Hard-correct on explicit events (force); otherwise only when drift grows
    // past ~0.5s so we don't hiccup the audio on every timeupdate tick.
    if (force || Math.abs(a.currentTime - v.currentTime) > 0.5) {
        a.currentTime = v.currentTime
    }
    if (!v.paused && a.paused && isPlay.value) a.play().catch(() => { /* noop */ })
}

function onVideoPlay() {
    isPlay.value = true
    applyVolume()
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => { /* noop */ })
    const a = audioEl.value
    if (a && url.audio) {
        syncAudio(true)
        a.play().catch(() => {})
    }
}

function onVideoPause() {
    isPlay.value = false
    const a = audioEl.value
    if (a && url.audio) a.pause()
}

// Video is stalling to buffer — hold the audio track without touching the
// play/pause state, then let @playing resync and resume it.
function onVideoWaiting() {
    const a = audioEl.value
    if (a && url.audio) a.pause()
}



const time = ref(0)
const duration = ref(0)
function play(e){
    time.value = e.target.currentTime
    duration.value = e.target.duration
    syncAudio(false)
    if (e.target.duration && e.target.currentTime >= e.target.duration - 0.4) {
        playNext()
    }
}

const pending = ref({
    isLoading: false,
    title: '',
    persentage: 0
})

async function downloadFile(item, quality) {
    if (!item?.id) return
    pending.value.title = item.title
    pending.value.isLoading = true
    try {
        // item.id is already the canonical page URL (any supported site); let
        // yt-dlp pick the extractor from it.
        await window.api.download(item.id, quality)
    } catch (err) {
        console.error('download failed:', err)
    } finally {
        pending.value.isLoading = false
    }
}

window.api.downloading((persent) => {
    pending.value.persentage = persent
    if (persent >= 100) {
        pending.value.isLoading = false
        pending.value.persentage = 0
    }
})

function close(){
    url.id = 'closed'
    url.title = ''
    showVideo.value = false
    isPlay.value = false
    const a = audioEl.value
    if (a) { a.pause(); a.currentTime = 0 }
    if (hls) { try { hls.destroy() } catch (e) { /* noop */ } hls = null }
    hlsActive.value = false
    stopEq()
    clearTimeout(idleTimer)
    controlsShown.value = true
    if (audioCtx && audioCtx.state === 'running') audioCtx.suspend().catch(() => { /* noop */ })
}

onBeforeUnmount(() => {
    stopEq()
    try { if (mediaSrcNode) mediaSrcNode.disconnect() } catch (e) { /* noop */ }
    try { if (audioCtx) audioCtx.close() } catch (e) { /* noop */ }
    if (hls) { try { hls.destroy() } catch (e) { /* noop */ } }
})

onMounted(() => {
    const webview = document.querySelector('#webview')
    if (!webview) return
    // Keep the hidden scraping webview zoomed out so many result cards fit the
    // viewport at once (lazy-rendered lists only populate what's near the fold).
    webview.addEventListener('dom-ready', () => {
        try { webview.setZoomFactor(activeSite.value?.zoom || 0.25) } catch (e) { /* noop */ }
    })
})



const isChangeSize = ref(localStorage.getItem('size-mode') === '1')

function fullScreen() {
    isChangeSize.value = !isChangeSize.value
    try { localStorage.setItem('size-mode', isChangeSize.value ? '1' : '0') } catch (e) { /* noop */ }
}

const allSearchList = JSON.parse(localStorage.getItem("searchList")) || [];
watch(search, () => {

    if (!search.value) {
        searchlist.value = allSearchList
    }

    if (search.value) {
        searchlist.value = allSearchList.filter((item) => {
            return item.toLowerCase().includes(search.value.trim())
        })
    } 

    
})




function addZero(num) {
    return num <= 9 ? '0'+ num: num
}

function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec || 0))
    const h = Math.floor(sec / 3600)
    const m = Math.floor((sec % 3600) / 60)
    const s = sec % 60
    return h ? `${h}:${addZero(m)}:${addZero(s)}` : `${m}:${addZero(s)}`
}

function handlePlay() {
    isPlay.value = !isPlay.value;
    const videoMode = document.querySelector('#video')
    if (!videoMode) return
    if (isPlay.value) {
        videoMode.play()
    } else {
        videoMode.pause()
    }
}

const hoverPct = ref(-1)
function handleProgressPosition(e){
    const bar = e.currentTarget
    const rect = bar.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    const position = ratio * duration.value
    const multivideo = bar.querySelector('#multivideo')

    if (e.type === 'click') {
        const v = videoParams.value
        if (v && duration.value) {
            v.currentTime = position
            syncAudio(true)
        }
    } else if (e.type === 'mousemove') {
        hoverPct.value = ratio * 100
        if (multivideo && !hlsActive.value && url.src) {
            multivideo.style.display = 'block'
            multivideo.style.left = Math.min(rect.width - 80, Math.max(80, ratio * rect.width)) + 'px'
            try { multivideo.currentTime = position } catch (err) { /* noop */ }
        }
    } else if (e.type === 'mouseleave') {
        hoverPct.value = -1
        if (multivideo) multivideo.style.display = 'none'
    }
}
    


function selectSearch(selected) {
    search.value = selected
    document.querySelector('#searchBtn').click()
    search.value = ''
}


</script>

<template>
    <!-- <video ref="videoParams" src="https://river-1.rutube.ru/hls-vod/nNPQ2gLsEL8Zco_98CaHxA/1785832790/2094/0x5000c500f1e5b533/3711bff089e241acb2f34a768da3f86e.mp4.m3u8?i=1920x1080_2929" autoplay></video> -->
    <div @scroll="handleSearch" class="view" :class="{ dark: !isDark }">
        <div class="nav">
            <select class="source-select" v-model="activeSiteId" title="Источник">
                <option style="color: #f0f0f0;" v-for="s in sites" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
            <div class="search">
                <input type="search" placeholder="Search..." v-model="search" @keyup.enter="handleSearch" list="search" />
                <button id="searchBtn" @click="handleSearch">
                    <svg-icon type="mdi" :path="mdiMagnify" />
                </button>
            </div>
            <div v-if="search && searchlist.length" :class="{ dark: !isDark }" class="suggest">
                <ul style="padding: 0; margin: 0;">
                    <li v-for="s in searchlist" style="display: flex; align-items: center; justify-content: space-between;" @click="selectSearch(s)">
                        <span>{{ s }}</span>
                        <button @click.stop="searchlist = searchlist.filter(item => item !== s);" style="padding: 0;"><svg-icon type="mdi" :path="mdiClose"></svg-icon></button>
                    </li>
                </ul>
            </div>
            <button class="icon-btn" title="Настройка сайтов" @click="showSettings = true">
                <svg-icon type="mdi" width="26" height="26" :path="mdiCog" />
            </button>
            <div class="toggle">
              <svg-icon type="mdi" width="34" height="34" :path="path" @click="path = path === mdiToggleSwitch ? mdiToggleSwitchOffOutline : mdiToggleSwitch; isDark = !isDark" />
            </div>
        </div>
        <webview id="webview" src="https://www.youtube.com" style="position: absolute; width: 500px; height: 400px; opacity: 0; pointer-events: none;"></webview>
        <div class="videos">
            <div v-for="video in videos" :key="video.id" class="video-card" @click="!video.id.includes(url.id) ? getVideo(video) : handlePlay()">
                <div class="thumb-wrap">
                    <img :src="video.img" class="thumb" loading="lazy" />
                    <div class="play-overlay">
                        <svg-icon viewBox="0 0 24 24" width="48" height="48" fill="white" :path="video.id.trim().includes(url.id) && isPlay ? mdiPause: mdiPlay">
                        </svg-icon>
                    </div>
                    <span :id="video.id.trim().includes(url.id) && !isPlay ? 'blinks': ''"
                    style="padding: 0px 6px; position: absolute; bottom: 2px; left: 2px; background-color: rgba(50, 50, 50)">
                        {{ !video.id.includes(url.id) ? video.durations : `${parseInt(time / 60)}:${addZero(parseInt(time % 60))}/${parseInt(duration / 60)}:${addZero(parseInt(duration % 60))}`}}
                    </span>
                    <div style="display: flex; flex-direction: row; color: green; position: absolute; right: 10px; bottom: 10px; box-shadow: 0 0 50px 14px black;">
                        <button @click.stop style="
                            background-color: green; display: flex;
                            justify-content: center; border: none; color: white;
                            align-items: center; font-size: 18px;"><svg-icon type="mdi" viewBox="0 0 24 24" width="20" height="20" fill="white" :path="mdiDownload"></svg-icon></button>
                            <select @click.stop @change.stop="downloadFile(video, $event.target.value)" name="quality" style="text-shadow: 0 0 7px rgb(0, 0, 0); appearance: none; padding: 5px 10px; border: 1px solid #ccc; background-color: transparent; outline: none; border-color: green;color: white;">
                                <option selected style="display: none; color: green; background-color: transparent;" value="скачать">скачать</option>
                                <option  v-for="(quality, i) in qualities" :key="i" style="color: green; background-color: transparent;">{{quality}}p</option>
                            </select>    
                    </div>
                </div>
                <div class="video-info" >
                    <h3 class="video-title">
                        {{ video.title.trim() }}
                    </h3>
                </div>
            </div>
        </div>
    </div>

    <div v-if="showVideo" id="player" class="player" :class="{ mini: isChangeSize, idle: !controlsShown && isPlay }"
        @mousemove="pokeControls" @mouseleave="controlsShown = isPlay ? false : true" @dblclick="fullScreen">

        <video playsinline id="video" ref="videoParams" class="player-video" crossorigin="anonymous" autoplay
            @timeupdate="play" @play="onVideoPlay" @playing="onVideoPlay" @pause="onVideoPause"
            @seeked="syncAudio(true)" @ratechange="syncAudio(true)" @waiting="onVideoWaiting" @error="onVideoError"
            :muted="!!url.audio || muted"></video>
        <audio v-if="url.audio" ref="audioEl" :src="url.audio" crossorigin="anonymous" preload="auto"></audio>

        <canvas ref="eqCanvas" class="player-eq" :hidden="!eqEnabled || isChangeSize"></canvas>

        <!-- click surface -->
        <div class="player-tap" @click="handlePlay" @dblclick.stop="fullScreen"></div>

        <button v-if="!isPlay" class="player-bigplay" @click.stop="handlePlay">
            <svg-icon type="mdi" width="42" height="42" fill="currentColor" :path="mdiPlay" />
        </button>

        <div class="player-scrim top"></div>
        <div class="player-scrim bottom"></div>

        <div class="player-top">
            <span class="player-title" :title="url.title">{{ url.title }}</span>
            <div class="player-top-btns">
                <button class="pbtn" :class="{ on: eqEnabled }" title="Эквалайзер" @click.stop="toggleEq">
                    <svg-icon type="mdi" width="20" height="20" fill="currentColor" :path="eqEnabled ? mdiEqualizer : mdiEqualizerOutline" />
                </button>
                <button class="pbtn" :title="isChangeSize ? 'Развернуть' : 'Свернуть в угол'" @click.stop="fullScreen">
                    <svg-icon type="mdi" width="20" height="20" fill="currentColor" :path="isChangeSize ? mdiFullscreen : mdiFullscreenExit" />
                </button>
                <button class="pbtn" title="Закрыть" @click.stop="close">
                    <svg-icon type="mdi" width="20" height="20" fill="currentColor" :path="mdiClose" />
                </button>
            </div>
        </div>

        <div class="player-bottom">
            <div class="player-seek" @click.stop="handleProgressPosition" @mousemove="handleProgressPosition" @mouseleave="handleProgressPosition">
                <div class="player-seek-track">
                    <div class="player-seek-hover" v-show="hoverPct >= 0" :style="{ width: hoverPct + '%' }"></div>
                    <div class="player-seek-fill" :style="{ width: (duration ? time / duration * 100 : 0) + '%' }"></div>
                    <div class="player-seek-knob" :style="{ left: (duration ? time / duration * 100 : 0) + '%' }"></div>
                </div>
                <video id="multivideo" muted :src="hlsActive ? undefined : (url.src || undefined)"></video>
            </div>

            <div class="player-row">
                <button class="pbtn" title="Предыдущее" @click.stop="playPrev"><svg-icon type="mdi" width="24" height="24" fill="currentColor" :path="mdiSkipPrevious" /></button>
                <button class="pbtn play" title="Пауза/Плей" @click.stop="handlePlay"><svg-icon type="mdi" width="30" height="30" fill="currentColor" :path="isPlay ? mdiPause : mdiPlay" /></button>
                <button class="pbtn" title="Следующее" @click.stop="playNext"><svg-icon type="mdi" width="24" height="24" fill="currentColor" :path="mdiSkipNext" /></button>

                <div class="player-vol">
                    <button class="pbtn" @click.stop="toggleMute"><svg-icon type="mdi" width="22" height="22" fill="currentColor" :path="volIcon" /></button>
                    <input class="player-vol-range" type="range" min="0" max="1" step="0.02"
                        :value="muted ? 0 : volume"
                        @input="volume = Number($event.target.value); muted = false; applyVolume()" @click.stop />
                </div>

                <span class="player-time">{{ fmtTime(time) }} <span class="dim">/ {{ fmtTime(duration) }}</span></span>

                <span class="player-spacer"></span>

                <div class="player-dl">
                    <svg-icon type="mdi" width="18" height="18" fill="currentColor" :path="mdiDownload" />
                    <select @click.stop @change="downloadFile(videos[score], $event.target.value); $event.target.selectedIndex = 0">
                        <option value="" hidden>скачать</option>
                        <option v-for="q in qualities" :key="q" :value="q">{{ q }}p</option>
                    </select>
                </div>

                <button class="pbtn" title="Размер" @click.stop="fullScreen"><svg-icon type="mdi" width="22" height="22" fill="currentColor" :path="isChangeSize ? mdiFullscreen : mdiFullscreenExit" /></button>
            </div>
        </div>
    </div>
    <div v-if="loading" style="background-color: rgba(0, 0, 0, .6); width: 100vw; height: 100vh; position: fixed; 
        display: flex; align-items: center; justify-content: center;">
        <h1 style="color: white;"><svg-icon class="animate" type="mdi" style="width: 50px; height: 50px;" :path="mdiLoading"></svg-icon></h1>
    </div>
    <div v-if="pending.isLoading" style="
            display: flex; flex-direction: column;
            justify-content: center;
            align-items: center; position: fixed; 
            left: 10px; width: 45%;
            height: 50px; background: rgba(0, 255, 0, .2);
            border: 1px solid limegreen; border-radius: 16px;" :style="`bottom: 15px`">
        <div style="width: 95%; display: flex; align-items: center; justify-content: space-between;">
            <span style="width: 350px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">{{ pending.title }}</span>
            <span style="color: white;">{{ !isNaN(pending.persentage) ? parseInt(pending.persentage): 0 }}%</span>
        </div>
        <div style="position: relative; width: 95%; height: 10px; background: silver; border-radius: 16px;">
            <span style="border-radius: 16px; position: absolute; background: red; top: 0; left: 0; right: 0; bottom: 0; transition: all .4s ease;"
            :style="`width:${pending.persentage}%; background-color:
            ${pending.persentage <= 20 ? 'red' : pending.persentage <= 45 ? 'orange': pending.persentage <= 67 ? '#facf6a': pending.persentage <= 80?'limegreen':'lime'}`"></span>
        </div>
    </div>

    <!-- ============ Settings: sites ============ -->
    <div v-if="showSettings" class="modal-backdrop" @click.self="showSettings = false; cancelEdit()">
        <div class="modal">
            <header>
                <h2>Источники</h2>
                <button class="icon-btn" @click="showSettings = false; cancelEdit()">
                    <svg-icon type="mdi" width="24" height="24" :path="mdiClose" />
                </button>
            </header>

            <template v-if="!editing">
                <ul class="site-list">
                    <li v-for="s in sites" :key="s.id">
                        <span class="site-name">{{ s.name }} <em v-if="BUILTIN_IDS.includes(s.id)">(встроенный)</em></span>
                        <span class="site-url">{{ s.homeUrl }}</span>
                        <button class="icon-btn" title="Изменить" @click="openEditSite(s)">
                            <svg-icon type="mdi" width="20" height="20" :path="mdiPencil" />
                        </button>
                        <button class="icon-btn" :title="BUILTIN_IDS.includes(s.id) ? 'Сбросить' : 'Удалить'" :disabled="!canRemoveSite(s)" @click="deleteSite(s)">
                            <svg-icon type="mdi" width="20" height="20" :path="mdiTrashCan" />
                        </button>
                    </li>
                </ul>
                <button class="btn primary" @click="openAddSite">
                    <svg-icon type="mdi" width="18" height="18" :path="mdiPlus" /> Добавить сайт
                </button>
                <p class="hint">
                    Совет: для Rutube/VK классы вида <code>wdp-card-…-a1b2</code> меняются — используй
                    <code>[class*="card-poster"]</code> вместо точного класса.
                </p>
            </template>

            <form v-else class="site-form" @submit.prevent="saveSite">
                <label>Название <input v-model="editing.name" placeholder="Rutube" required /></label>
                <label>URL сайта <input v-model="editing.homeUrl" placeholder="https://rutube.ru" required /></label>

                <fieldset>
                    <legend>Поиск</legend>
                    <label class="row">
                        <span>Способ</span>
                        <select v-model="editing.search.mode">
                            <option value="api">JSON API (надёжнее)</option>
                            <option value="url">по URL страницы</option>
                            <option value="form">через поле ввода</option>
                        </select>
                    </label>
                    <label v-if="editing.search.mode === 'url'">
                        URL поиска (с <code>{q}</code>)
                        <input v-model="editing.search.urlTemplate" placeholder="https://site.com/search?q={q}" />
                    </label>
                    <template v-else-if="editing.search.mode === 'form'">
                        <label>Селектор поля ввода
                            <input v-model="editing.search.inputSelector" placeholder='input[name="search"]' />
                        </label>
                        <label>Селектор кнопки поиска (необязательно)
                            <input v-model="editing.search.submitSelector" placeholder='button[type="submit"]' />
                        </label>
                    </template>
                </fieldset>

                <fieldset v-if="editing.search.mode === 'api'">
                    <legend>Поля ответа API</legend>
                    <label>URL API (с <code>{q}</code>)
                        <input v-model="editing.search.apiUrl" placeholder="https://rutube.ru/api/search/video/?query={q}&format=json" />
                    </label>
                    <label>Путь к массиву результатов
                        <input v-model="editing.search.resultsPath" placeholder="results  (или data.items)" />
                    </label>
                    <label class="row"><span>id (поле-ссылка)</span><input v-model="editing.search.map.id" placeholder="video_url" /></label>
                    <label class="row"><span>id-шаблон</span><input v-model="editing.search.map.idTemplate" placeholder="https://site/video{owner_id}_{id}" /></label>
                    <label class="row"><span>заголовок</span><input v-model="editing.search.map.title" placeholder="title" /></label>
                    <label class="row"><span>превью</span><input v-model="editing.search.map.img" placeholder="thumbnail_url  (или image.0.url)" /></label>
                    <label class="row"><span>длительность</span><input v-model="editing.search.map.duration" placeholder="duration (сек)" /></label>
                    <p class="hint" style="margin: 2px 0 0;">Заполни либо «id», либо «id-шаблон» ({поля} из ответа API).</p>
                </fieldset>

                <fieldset v-else>
                    <legend>Разбор результатов (DOM)</legend>
                    <label>Селектор карточки <input v-model="editing.scrape.cardSelector" placeholder='[class*="video-card"]' /></label>
                    <label class="row">
                        <span>Ссылка</span>
                        <input v-model="editing.scrape.linkSelector" placeholder="a" />
                        <input v-model="editing.scrape.linkAttr" placeholder="href" style="max-width: 90px;" />
                    </label>
                    <label>Селектор заголовка <input v-model="editing.scrape.titleSelector" placeholder='[class*="title"]' /></label>
                    <label class="row">
                        <span>Превью</span>
                        <input v-model="editing.scrape.thumbSelector" placeholder="img" />
                        <input v-model="editing.scrape.thumbAttr" placeholder="src" style="max-width: 90px;" />
                    </label>
                    <label>Селектор длительности <input v-model="editing.scrape.durationSelector" placeholder='[class*="time"]' /></label>
                    <label class="row">
                        <span>Мин. результатов</span>
                        <input type="number" v-model.number="editing.scrape.minResults" min="1" max="40" style="max-width: 90px;" />
                        <label class="chk"><input type="checkbox" v-model="editing.scrape.scrollToLoad" /> подгружать скроллом</label>
                    </label>
                </fieldset>

                <label>Формат yt-dlp (необязательно)
                    <input v-model="editing.ytdlpFormat" placeholder="напр. b[vcodec!=none][acodec!=none]/b — если поток не играет" />
                </label>

                <div class="test-box" v-if="testResult">
                    <span v-if="testResult.error" class="err">Ошибка: {{ testResult.error }}</span>
                    <template v-else>
                        <strong>Найдено: {{ testResult.count }}</strong>
                        <div class="test-sample">
                            <div v-for="(r, i) in testResult.sample" :key="i">
                                <img :src="r.img" />
                                <span>{{ r.title || '(без заголовка)' }}</span>
                            </div>
                        </div>
                    </template>
                </div>

                <div class="form-actions">
                    <button type="button" class="btn" :disabled="testing" @click="testSite">
                        {{ testing ? 'Тест…' : 'Тест' }}
                    </button>
                    <span style="flex: 1;"></span>
                    <button type="button" class="btn" @click="cancelEdit">Отмена</button>
                    <button type="submit" class="btn primary">Сохранить</button>
                </div>
            </form>
        </div>
    </div>
</template>

<style scoped>
*::-webkit-scrollbar {
  width: 10px;                          
  height: 10px;  
  background-color: transparent;        
}

*::-webkit-scrollbar-thumb   {
  background: #2e2e2e;                 
  border-radius: 8px;                   
}

.animate{
    animation: loading 1s linear infinite;
    width: 50px;
    height: 50px;
}

@keyframes loading {
    0% {
        transform: rotate(0deg);
    }
    100% {
        transform: rotate(360deg);
    }
}

.view {
    min-height: 100vh;
    background: #ffffff;
    color: #0f0f0f;
    transition: background 0.25s ease, color 0.25s ease;
    overflow: auto;
}
.view.dark {
    background: #0f0f0f;
    color: #f1f1f1;
}

.nav {
    display: flex;
    align-items: center;
    padding: 14px 24px;
    border-bottom: 1px solid rgba(128, 128, 128, 0.25);
    position: sticky;
    top: 0;
    margin: 0;
    background: inherit;
    z-index: 10;
    -webkit-app-region: drag;
}

.search {
    flex: 1;
    max-width: 600px;
    -webkit-app-region: no-drag;
    display: flex;
    align-items: center;
    border: 1px solid rgba(128, 128, 128, 0.4);
    border-radius: 999px;
    overflow: hidden;
    background: transparent;
}
.search input {
    flex: 1;
    border: none;
    outline: none;
    background: transparent;
    color: inherit;
    font-size: 14px;
}
.search button {
    border: none;
    background: none;
    padding: 0 16px;
    cursor: pointer;
    display: flex;
    align-items: center;
    color: inherit;
    transition: background 0.2s ease;
}
.search button:hover {
    background: rgba(128, 128, 128, 0.25);
}

.source-select {
    -webkit-app-region: no-drag;
    margin-right: 12px;
    padding: 7px 10px;
    border-radius: 8px;
    border: 1px solid rgba(128, 128, 128, 0.4);
    background: inherit;
    color: inherit;
    font-size: 13px;
    cursor: pointer;
    outline: none;
}
.source-select option { color: initial; }

.icon-btn {
    -webkit-app-region: no-drag;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    background: transparent;
    color: inherit;
    cursor: pointer;
    padding: 6px;
    border-radius: 8px;
    opacity: 0.8;
    transition: background 0.15s ease, opacity 0.15s ease;
}
.icon-btn:hover { background: rgba(128, 128, 128, 0.22); opacity: 1; }
.icon-btn:disabled { opacity: 0.3; cursor: default; }

.nav .icon-btn { margin-left: 8px; }

.suggest {
    -webkit-app-region: no-drag;
    position: absolute;
    top: 52px;
    left: 140px;
    width: 560px;
    max-height: 260px;
    overflow: auto;
    background: #fff;
    color: #0f0f0f;
    border: 1px solid rgba(128, 128, 128, 0.4);
    border-radius: 10px;
    z-index: 20;
}
.suggest.dark { background: #1c1c1c; color: #f1f1f1; }
.suggest li { list-style: none; padding: 8px 12px; cursor: pointer; }
.suggest li:hover { background: rgba(128, 128, 128, 0.18); }
.suggest button { border: none; background: transparent; color: inherit; cursor: pointer; }

.modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.55);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 2000;
}
.modal {
    width: min(680px, 94vw);
    max-height: 88vh;
    overflow: auto;
    background: #fff;
    color: #111;
    border-radius: 14px;
    padding: 20px 22px;
}
.view.dark ~ .modal-backdrop .modal { background: #1b1b1b; color: #eee; }
.modal header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 14px;
}
.modal h2 { margin: 0; font-size: 18px; }

.site-list { list-style: none; padding: 0; margin: 0 0 14px; }
.site-list li {
    display: grid;
    grid-template-columns: 1fr auto auto;
    grid-template-areas: "name edit del" "url edit del";
    gap: 0 4px;
    align-items: center;
    padding: 10px 4px;
    border-bottom: 1px solid rgba(128, 128, 128, 0.2);
}
.site-list .site-name { grid-area: name; font-weight: 600; }
.site-list .site-name em { font-weight: 400; opacity: 0.55; font-size: 12px; }
.site-list .site-url { grid-area: url; font-size: 12px; opacity: 0.6; word-break: break-all; }

.btn {
    -webkit-app-region: no-drag;
    padding: 8px 14px;
    border-radius: 8px;
    border: 1px solid rgba(128, 128, 128, 0.45);
    background: transparent;
    color: inherit;
    font-size: 13px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
}
.btn:hover { background: rgba(128, 128, 128, 0.16); }
.btn.primary { background: #2f7d32; border-color: #2f7d32; color: #fff; }
.btn.primary:hover { background: #276b2a; }
.btn:disabled { opacity: 0.5; cursor: default; }

.hint { font-size: 12px; opacity: 0.7; line-height: 1.5; margin-top: 14px; }
.hint code, .site-form code { background: rgba(128, 128, 128, 0.18); padding: 1px 5px; border-radius: 4px; font-size: 11px; }

.site-form { display: flex; flex-direction: column; gap: 12px; }
.site-form label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; opacity: 0.85; }
.site-form input, .site-form select {
    padding: 8px 10px;
    border-radius: 7px;
    border: 1px solid rgba(128, 128, 128, 0.4);
    background: transparent;
    color: inherit;
    font-size: 13px;
    outline: none;
}
.site-form input:focus, .site-form select:focus { border-color: #2f7d32; }
.site-form fieldset {
    border: 1px solid rgba(128, 128, 128, 0.3);
    border-radius: 10px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
}
.site-form legend { font-size: 12px; font-weight: 600; padding: 0 6px; opacity: 0.8; }
.site-form label.row { flex-direction: row; align-items: center; gap: 8px; }
.site-form label.row > span { min-width: 110px; }
.site-form label.row input { flex: 1; }
.site-form label.chk { flex-direction: row; align-items: center; gap: 6px; white-space: nowrap; }

.test-box {
    border: 1px dashed rgba(128, 128, 128, 0.5);
    border-radius: 8px;
    padding: 10px;
    font-size: 13px;
}
.test-box .err { color: #d33; }
.test-sample { display: flex; gap: 10px; margin-top: 8px; }
.test-sample > div { width: 33%; font-size: 11px; }
.test-sample img { width: 100%; aspect-ratio: 16/9; object-fit: cover; border-radius: 5px; background: #000; }

.form-actions { display: flex; align-items: center; gap: 8px; margin-top: 4px; }

.user, .toggle {
    display: flex;
    align-items: center;
    cursor: pointer;
    color: inherit;
    opacity: 0.85;
    transition: opacity 0.2s ease;
}
.user:hover, .toggle:hover {
    opacity: 1;
}

.videos {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 24px;
    padding: 24px;
}
#blinks {
    animation: blinks 1s infinite none;
}

@keyframes blinks {
    0% {
        opacity: 1;
    }
    50% {
        opacity: 0;
    }
    100%{
        opacity: 1;
    }
}

.video-card {
    cursor: pointer;
    border-radius: 12px;
    overflow: hidden;
    background: rgba(128, 128, 128, 0.06);
    transition: transform 0.2s ease, box-shadow 0.2s ease;
}
.video-card:hover {
    transform: translateY(-4px);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15);
}

.thumb-wrap {
    position: relative;
    width: 100%;
    aspect-ratio: 16 / 9;
    overflow: hidden;
    background: #000;
}
.thumb {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
}

.play-overlay {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0);
    opacity: 0;
    transition: background 0.2s ease, opacity 0.2s ease;
}
.video-card:hover .play-overlay {
    background: rgba(0, 0, 0, 0.35);
    opacity: 1;
}

.video-info {
    padding: 12px 14px 16px;
}

.video-title {
    font-size: 15px;
    font-weight: 600;
    line-height: 1.35;
    margin: 0 0 6px;
    display: -webkit-box;
    /* -webkit-line-clamp: 2; */
    -webkit-box-orient: vertical;
    overflow: hidden;
}

.video-channel {
    font-size: 13px;
    opacity: 0.7;
    margin: 0 0 2px;
}

.video-date {
    font-size: 12px;
    opacity: 0.5;
    margin: 0;
}

/* ---------------- player ---------------- */
.player {
    position: fixed;
    inset: 0;
    background: #000;
    z-index: 1000;
    overflow: hidden;
    transition: inset .22s ease, width .22s ease, height .22s ease, border-radius .22s ease;
}
.player.mini {
    inset: auto 16px 16px auto;
    width: 380px;
    height: 224px;
    border-radius: 12px;
    box-shadow: 0 16px 50px rgba(0, 0, 0, 0.55);
}
.player.idle { cursor: none; }
.player.idle .player-top,
.player.idle .player-bottom,
.player.idle .player-scrim { opacity: 0; pointer-events: none; }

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

.player-tap { position: absolute; inset: 0; z-index: 3; }

.player-scrim {
    position: absolute;
    left: 0;
    right: 0;
    z-index: 4;
    pointer-events: none;
    transition: opacity .2s ease;
}
.player-scrim.top { top: 0; height: 88px; background: linear-gradient(rgba(0,0,0,0.6), transparent); }
.player-scrim.bottom { bottom: 0; height: 150px; background: linear-gradient(transparent, rgba(0,0,0,0.75)); }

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
.player-bigplay:hover { background: rgba(56, 189, 248, 0.85); }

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
    transition: opacity .2s ease;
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
.player-top-btns { display: flex; gap: 2px; }

.player-bottom {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 7;
    padding: 6px 14px 12px;
    color: #fff;
    transition: opacity .2s ease;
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
    transition: height .12s ease;
}
.player-seek:hover .player-seek-track { height: 6px; }
.player-seek-hover,
.player-seek-fill {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    border-radius: 3px;
}
.player-seek-hover { background: rgba(255, 255, 255, 0.25); }
.player-seek-fill { background: #38bdf8; }
.player-seek-knob {
    position: absolute;
    top: 50%;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: #38bdf8;
    transform: translate(-50%, -50%);
    opacity: 0;
    transition: opacity .12s ease;
}
.player-seek:hover .player-seek-knob { opacity: 1; }

#multivideo {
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
    transition: background .15s ease, opacity .15s ease, transform .1s ease;
}
.pbtn:hover { background: rgba(255, 255, 255, 0.16); opacity: 1; }
.pbtn:active { transform: scale(0.92); }
.pbtn.play { color: #fff; }
.pbtn.on { color: #38bdf8; }

.player-vol { display: flex; align-items: center; }
.player-vol-range {
    width: 0;
    opacity: 0;
    height: 4px;
    accent-color: #38bdf8;
    cursor: pointer;
    transition: width .18s ease, opacity .18s ease;
}
.player-vol:hover .player-vol-range,
.player-vol-range:focus { width: 78px; opacity: 1; margin: 0 6px 0 2px; }

.player-time { font-size: 12px; font-variant-numeric: tabular-nums; margin-left: 6px; white-space: nowrap; }
.player-time .dim { opacity: 0.6; }
.player-spacer { flex: 1; }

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
.player-dl select option { color: #111; }

.player.mini .player-eq,
.player.mini .player-title,
.player.mini .player-vol,
.player.mini .player-dl,
.player.mini .player-time,
.player.mini .player-scrim.bottom { display: none; }
.player.mini .player-bottom { padding: 4px 8px 8px; }
.player.mini .player-row { gap: 0; }
.player.mini .player-bigplay { width: 54px; height: 54px; }

</style>
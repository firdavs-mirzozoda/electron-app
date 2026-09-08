<script setup>
import { ref, reactive, onBeforeUnmount, nextTick, onMounted, onWatcherCleanup, watch, onUnmounted, computed } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import { mdiAccount, mdiMagnify, mdiToggleSwitch, mdiToggleSwitchOffOutline, mdiClose, mdiDownload, mdiPlay, mdiPause, mdiLoading, mdiSkipNext, mdiSkipPrevious, mdiCog, mdiPlus, mdiTrashCan, mdiPencil  } from '@mdi/js'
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
    audio: ''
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

const BUILTIN_SITES = [YOUTUBE_SITE, RUTUBE_SITE]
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
    const apiUrl = cfg.apiUrl.replace('{q}', encodeURIComponent(query))
    // Routed through the main process — site APIs reject cross-site browser fetch.
    const json = await window.api.apiSearch(apiUrl)
    const arr = getPath(json, cfg.resultsPath)
    if (!Array.isArray(arr)) throw new Error('resultsPath не указывает на массив')
    const map = cfg.map || {}
    return arr
        .map((r) => ({
            id: String(getPath(r, map.id) || ''),
            title: String(getPath(r, map.title) || '').trim(),
            img: String(getPath(r, map.img) || ''),
            durations: fmtDuration(map.duration ? getPath(r, map.duration) : '')
        }))
        .filter((v) => v.id)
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
        search: {
            mode: 'url',
            urlTemplate: '',
            inputSelector: '',
            submitSelector: '',
            apiUrl: '',
            resultsPath: 'results',
            map: { id: '', title: '', img: '', duration: '' }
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
    editing.value = JSON.parse(JSON.stringify(site))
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
        if (!d.search.apiUrl.includes('{q}') || !d.search.map.id.trim()) {
            alert('Для API: нужен URL с {q} и поле «id (ссылка на видео)»')
            return
        }
    } else if (!d.scrape.cardSelector.trim()) {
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






let score = ref(0)
async function getVideo(item) {
    if (!item || !item.id) return
    const start = item.id.indexOf('/')
    const end = item.id.indexOf('&')
    score = videos.value.findIndex(v => v.id == item.id)
    const id = end === -1 ? item.id.slice(start + 1) : item.id.slice(start + 1, end)
    loading.value = true
    showVideo.value = false

    let source
    try {
        source = await window.api.getStream(item.id)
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
    url.audio = source.audio || ''
    url.src = source.video

    isPlay.value = true
    showVideo.value = true
    await nextTick()
    attachSource()
    syncAudio(true)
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
    if (e.target.currentTime == e.target.duration) {
        getVideo(videos.value[++score])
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
    showVideo.value = false
    isPlay.value = false
    const a = audioEl.value
    if (a) { a.pause(); a.currentTime = 0 }
    if (hls) { try { hls.destroy() } catch (e) { /* noop */ } hls = null }
    hlsActive.value = false
}

onMounted(() => {
    const webview = document.querySelector('#webview')
    if (!webview) return
    // Keep the hidden scraping webview zoomed out so many result cards fit the
    // viewport at once (lazy-rendered lists only populate what's near the fold).
    webview.addEventListener('dom-ready', () => {
        try { webview.setZoomFactor(activeSite.value?.zoom || 0.25) } catch (e) { /* noop */ }
    })
})



const isChangeSize = ref(localStorage.getItem('size-mode'))

function fullScreen(e) {
    isChangeSize.value = !isChangeSize.value 
    localStorage.setItem('size-mode', isChangeSize.value)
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

function handleProgressPosition(e){
    const multivideo = document.querySelector('#multivideo')
    const position = (e.offsetX / e.target.clientWidth) * duration.value
    if (e.type == 'click' && document.getElementById('video').src) {
        videoParams.value.currentTime = position
        syncAudio(true)
        e.target.querySelector('span').style.width = e.offsetX + 'px'
    } else if (e.type == 'mousemove') {
        multivideo.style.display = 'flex'
        multivideo.style.left = e.offsetX  + 'px'
        // e.target.querySelector('span').style.width = e.offsetX + 'px' 
        multivideo.currentTime = position
    } else if (e.type == 'mouseleave') {
        multivideo.style.display = 'none'
        // e.target.querySelector('span').style.width = '' 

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

    <div @dblclick="fullScreen" v-if="showVideo"
        :style="{
            minWidth: isChangeSize ? '300px' : '100vw',
            height: isChangeSize ? '250px' : '100vh',
            right: isChangeSize ? '15px' : '0',
            bottom: isChangeSize ? '10px' : '0'
        }"
        :data-items = "isChangeSize"
        style = "
            position: fixed;
            background-color: black;
            z-index : 1000;
            opacity : 1;
            display : flex;
            align-items : center;
            justify-content : center;
            "
            id="player">
         <video playsinline id="video" ref="videoParams"
         @timeupdate="play" @play="onVideoPlay" @playing="onVideoPlay" @pause="onVideoPause"
         @seeked="syncAudio(true)" @ratechange="syncAudio(true)" @waiting="onVideoWaiting"
         @error="onVideoError"
         :muted="!!url.audio"
         style="width: 100%; height: 100%;" autoplay
         >
        </video>
        <audio v-if="url.audio" ref="audioEl" :src="url.audio" preload="auto" style="display: none;"></audio>

        <div style="width: 95%; position: absolute; bottom: 50px; display: flex; justify-content: space-between; color: white;">
            <span style="text-shadow: 0 0 3px black;">{{addZero(parseInt(time / 60))}}:{{addZero(parseInt(time % 60))}}</span>
            <span style="text-shadow: 0 0 3px black;">{{addZero(parseInt(duration / 60))}}:{{addZero(parseInt(duration % 60))}}</span>
        </div>
        <video id="multivideo" :src="hlsActive ? undefined : (url.src || undefined)" style="position: absolute; z-index: 2; bottom: 65px; max-width: 150px; display: none; height: 80px; border: 1px solid white;"></video>
        <div id="progress" @dblclick.stop @click="handleProgressPosition" @mousemove="handleProgressPosition" @mouseleave="handleProgressPosition" style="cursor: pointer; width: 100%; height: 7px; background: rgba(0,0,0,0.2); position: absolute; bottom: 45px; left: 0;">
            <span style="pointer-events: none; position: absolute; top: 0; left: 0; right: 0; bottom: 0; background: rgba(255, 255, 255, .6);" :style="`width: ${time * 100 / duration}%;`"></span>
        </div>
        <div style="display: flex; flex-direction: row; color: green; position: absolute; right: 10px; bottom: 10px;">
             <button style="
             background-color: green; display: flex;
             justify-content: center; border: none; color: white;
              align-items: center; font-size: 18px;"><svg-icon type="mdi" viewBox="0 0 24 24" width="20" height="20" fill="white" :path="mdiDownload"></svg-icon></button>
            <select @dblclick.stop @change="downloadFile(videos[score], $event.target.value)" name="quality" style="appearance: none; padding: 5px 10px; border: 1px solid #ccc;
             background-color: transparent; outline: none; border-color: green;color: white;">
                <option  v-for="(quality, i) in qualities" :key="i" style="color: green; background-color: transparent;">{{quality}}p</option>
            </select>    
        </div>
        <button @click="close" style="position: absolute; cursor: pointer; top: 15px; right: 10px; border:none; background: transparent; color: white;
         font-weight: 700; font-size: 28px; transform: scale(1.1); z-index: 1100;">
            <svg-icon type="mdi" :path="mdiClose"></svg-icon> 
        </button>
        <div :style="score > videos.length ? 'color: black;':''" @dblclick.stop @click="getVideo(videos[++score])" style="position: absolute; left: 65%; top: 50%; transform: translate(-50%, -50%); cursor: pointer;" :title="videos[++score]?  videos[++score].title:''">
            <svg-icon viewBox="0 0 24 24" width="48" height="48" fill="white" :path="mdiSkipNext">
            </svg-icon>
        </div>
        <div @dblclick.stop @click="handlePlay" style="position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); cursor: pointer;">
            <svg-icon style="pointer-events: none;" viewBox="0 0 24 24" width="58" height="58" fill="white" :path="videos.find(item => videos[score].id == item.id) && isPlay ? mdiPause: mdiPlay">
            </svg-icon>
        </div>
        <div :style="score < 1 ? 'color: black;':''" @dblclick.stop @click="getVideo(videos[--score])" style="position: absolute; left: 35%; top: 50%; transform: translate(-50%, -50%); cursor: pointer;" :title="videos[--score]?  videos[--score].title:''">
            <svg-icon viewBox="0 0 24 24" width="48" height="48" fill="white" :path="mdiSkipPrevious ">
            </svg-icon>
        </div>
         <button @dblclick.stop @click="fullScreen" style="position: absolute; cursor: pointer; top: 11px; right: 50px; border:none; background: transparent; color: white;
         font-weight: 700; font-size: 23px; transform: scale(1); z-index: 1100;">&#9974;</button>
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
                    <label class="row"><span>id (ссылка на видео)</span><input v-model="editing.search.map.id" placeholder="video_url" /></label>
                    <label class="row"><span>заголовок</span><input v-model="editing.search.map.title" placeholder="title" /></label>
                    <label class="row"><span>превью</span><input v-model="editing.search.map.img" placeholder="thumbnail_url" /></label>
                    <label class="row"><span>длительность</span><input v-model="editing.search.map.duration" placeholder="duration (сек)" /></label>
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

#player {
    transition: all .2s ease-in-out;
}

</style>
import {
  app,
  shell,
  BrowserWindow,
  ipcMain,
  session,
  nativeImage,
  desktopCapturer,
  net
} from 'electron'
import { execFile, spawn } from 'child_process'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { findFilmInFrames, framesFromLink } from './movie'
import { shazamLookup, songFromFile, songFromLink } from './shazam'
import {
  forgetRecording,
  listRecordings,
  saveClip,
  saveScreenshot,
  showInFolder,
  startRecording,
  stopAllRecordings,
  stopRecording
} from './extras'
import { countryGuideUrl, guideFor } from './epg'
import { vkSearch } from './vk'
import { createRecommender } from './recommend'
import { closePip, openPip, pipBack, pipContentsId, pipState } from './pip'
import {
  remoteStatus,
  resetPairing,
  resumeRemote,
  setRemoteLists,
  setRemoteState,
  startRemote,
  stopRemote
} from './remote'
import { loadChannels, loadPlaylist, probeStreams } from './tv'
import {
  initInstagram,
  instagramArgs,
  instagramLoggedIn,
  instagramLogin,
  instagramLogout
} from './instagram'

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

// yt-dlp and ffmpeg ship in resources/ (see README), unpacked from the asar in builds.
const binPath = is.dev
  ? join(__dirname, '../../resources')
  : join(process.resourcesPath, 'app.asar.unpacked', 'resources')
const BIN_NAMES = {
  win32: { ytDlp: 'yt-dlp.exe', ffmpeg: 'ffmpeg.exe' },
  darwin: { ytDlp: 'yt-dlp_macos', ffmpeg: 'ffmpeg' }
}
const binNames = BIN_NAMES[process.platform] || { ytDlp: 'yt-dlp', ffmpeg: 'ffmpeg' }
let tvSession = null // { referrer, userAgent } of the TV channel that is playing
let mainWin = null
const toMain = (channel, payload) => {
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send(channel, payload)
}

// the page of the app, also for the floating player (with #pip)
function loadPage(win, hash = '') {
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'] + (hash ? '#' + hash : ''))
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'), hash ? { hash } : undefined)
  }
}
const ytDlpPath = join(binPath, binNames.ytDlp)
const ffmpegPath = join(binPath, binNames.ffmpeg)

// Sites and yt-dlp get the same UA as Chrome, without the Electron/app tokens
// that make some sites serve a degraded page.
let BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'

function toPlainChromeUA(ua) {
  return String(ua || BROWSER_UA)
    .replace(/\sElectron\/\S+/i, '')
    .replace(/\s\S+\/\S+(?=\sChrome\/)/, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

const DEFAULT_STREAM_FORMAT =
  'bv*[vcodec^=avc1][height<=1080]+ba[acodec^=mp4a]/b[height<=1080]/bv*[height<=1080]+ba/b'

function pickFormat(format) {
  return (typeof format === 'string' && format.trim()) || DEFAULT_STREAM_FORMAT
}

// Common yt-dlp arguments. The URL goes after `--` so a value that starts
// with "-" can never be read as an option.
function ytDlpArgs(url, ...options) {
  return [
    '--user-agent',
    BROWSER_UA,
    '--no-playlist',
    '--no-warnings',
    ...instagramArgs(url),
    ...options,
    '--',
    url
  ]
}

function liveNotStarted(errorMsg) {
  if (!/live event will begin|premieres in|live event/i.test(errorMsg)) return null
  return {
    success: false,
    error: 'Трансляция ещё не началась',
    isLiveScheduled: true,
    message: errorMsg.match(/will begin in (.*)/)?.[1] || 'Скоро начнётся'
  }
}

// Everything the player needs from one yt-dlp run:
//   master — the site's HLS master playlist with every quality in it. hls.js
//            plays it and switches quality on the fly (next segment, no stop),
//            like YouTube's own player.
//   video/audio — the usual stream URLs, used when a site has no HLS master.
//   ladder — progressive qualities for that fallback ({ height, url, hasAudio }).
function playInfo(info) {
  const formats = Array.isArray(info.formats) ? info.formats : []
  const hasVideo = (f) => f.vcodec && f.vcodec !== 'none'
  const hasAudio = (f) => !!f.acodec && f.acodec !== 'none'

  // HLS masters: pick the one reaching the highest resolution; on a tie
  // prefer a master whose variants carry audio themselves.
  const masters = new Map()
  for (const f of formats) {
    if (!/m3u8/.test(f.protocol || '') || !f.manifest_url || f.vcodec === 'none') continue
    const m = masters.get(f.manifest_url) || { url: f.manifest_url, height: 0, audio: false }
    m.height = Math.max(m.height, f.height || 0)
    m.audio = m.audio || hasAudio(f)
    masters.set(f.manifest_url, m)
  }
  const master =
    [...masters.values()].sort((a, b) => b.height - a.height || b.audio - a.audio)[0] || null

  // progressive fallback ladder: best plain-https video per height, H.264 first
  const byHeight = new Map()
  for (const f of formats) {
    if (!/^https?$/.test(f.protocol || '') || !f.url || !f.height || f.vcodec === 'none') continue
    const prev = byHeight.get(f.height)
    const avc = /^avc1/.test(f.vcodec || '') ? 1 : 0
    const score = avc * 1e9 + (f.tbr || 0)
    if (!prev || score > prev.score) {
      byHeight.set(f.height, { height: f.height, url: f.url, hasAudio: hasAudio(f), score })
    }
  }
  const ladder = [...byHeight.values()]
    .sort((a, b) => b.height - a.height)
    .map(({ height, url, hasAudio }) => ({ height, url, hasAudio }))
  const audioOnly = formats
    .filter((f) => /^https?$/.test(f.protocol || '') && f.url && f.vcodec === 'none' && hasAudio(f))
    .sort(
      (a, b) => /^mp4a/.test(b.acodec) - /^mp4a/.test(a.acodec) || (b.abr || 0) - (a.abr || 0)
    )[0]

  const requested = info.requested_formats || [info]
  const v = requested.find(hasVideo) || requested[0]
  const a = requested.find((f) => f !== v && hasAudio(f))

  return {
    success: true,
    subtitles: subtitleTracks(info),
    master: master ? master.url : null,
    video: v?.url || '',
    audio: a?.url || '',
    ladder,
    ladderAudio: audioOnly?.url || '',
    title: info.title || '',
    // for the recommendations: what this video is about and whose it is
    meta: {
      channel: info.channel || info.uploader || '',
      channelId: info.channel_id || '',
      tags: (info.tags || []).slice(0, 20),
      categories: info.categories || [],
      duration: info.duration || 0
    },
    userAgent: BROWSER_UA
  }
}

// Subtitles the site has: the ones people made, and for YouTube also the automatic ones in
// the original language and machine-translated into Russian and English.
// json3 (YouTube's own) is preferred: its automatic captions have no repeated lines.
function subtitleTracks(info) {
  const out = []
  const pick = (formats) =>
    (formats || []).find((f) => f.ext === 'json3') || (formats || []).find((f) => f.ext === 'vtt')
  for (const [lang, formats] of Object.entries(info.subtitles || {})) {
    if (lang === 'live_chat') continue
    const f = pick(formats)
    if (f?.url) out.push({ lang, url: f.url, ext: f.ext, auto: false })
  }
  const auto = info.automatic_captions || {}
  const original = Object.keys(auto).find((k) => k.endsWith('-orig'))
  for (const lang of [original, 'ru', 'en'].filter(Boolean)) {
    if (out.some((t) => t.lang === lang)) continue
    const f = pick(auto[lang])
    if (f?.url) {
      out.push({ lang, url: f.url, ext: f.ext, auto: true, original: lang === original })
    }
  }
  return out
}

function registerIpc() {
  const windowOf = (event) => BrowserWindow.fromWebContents(event.sender)

  ipcMain.on('window-minimize', (event) => windowOf(event)?.minimize())
  ipcMain.on('window-maximize', (event) => {
    const win = windowOf(event)
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.on('window-close', (event) => windowOf(event)?.close())
  ipcMain.handle('window-is-maximized', (event) => !!windowOf(event)?.isMaximized())

  ipcMain.on('set-app-icon', (event, pngDataUrl) => {
    if (process.platform === 'darwin' || typeof pngDataUrl !== 'string') return
    try {
      const img = nativeImage.createFromDataURL(pngDataUrl)
      if (!img.isEmpty()) windowOf(event)?.setIcon(img)
    } catch (e) {
      console.warn('set-app-icon failed:', e)
    }
  })

  // Site search APIs reject a cross-site fetch from the page, so it runs here.
  ipcMain.handle('api-search', async (_, apiUrl) => {
    let origin = ''
    try {
      origin = new URL(apiUrl).origin
    } catch {
      // not a valid URL: fetch below reports it
    }
    const res = await fetch(apiUrl, {
      signal: AbortSignal.timeout(15000),
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'ru,en;q=0.9',
        ...(origin ? { Referer: origin + '/' } : {})
      }
    })
    if (!res.ok) throw new Error('HTTP ' + res.status + ' от ' + origin)
    return await res.json()
  })

  // Song recognition: the page fingerprints the sound (lib/shazamSignature.js), only the
  // fingerprint goes to Shazam (shazam.js).
  ipcMain.handle('shazam-recognize', (_, signature) => shazamLookup(signature))

  // the song in a video behind a link: its sound is fingerprinted here (see shazam.js)
  ipcMain.handle('shazam-link', (_, link) => {
    const url = String(link || '').trim()
    if (!/^https?:\/\/\S+$/i.test(url)) {
      throw new Error('Нужна ссылка, которая начинается с http:// или https://')
    }
    return songFromLink(url, {
      ytDlpPath,
      ffmpegPath,
      userAgent: BROWSER_UA,
      extraArgs: instagramArgs(url)
    })
  })
  // Instagram: the user's own login, used by yt-dlp for reels shown only to logged-in people
  ipcMain.handle('instagram-status', () => instagramLoggedIn())
  ipcMain.handle('instagram-login', () => instagramLogin(mainWin, BROWSER_UA))
  ipcMain.handle('instagram-logout', () => instagramLogout())
  // ...and in an audio or video file of the user's (a path from the file picker)
  ipcMain.handle('shazam-file', (_, file) => songFromFile(String(file || ''), { ffmpegPath }))

  ipcMain.handle('tv-channels', (event) =>
    loadChannels(() => {
      if (!event.sender.isDestroyed()) event.sender.send('tv-updated')
    })
  )

  // Headers a TV channel wants (Referer / User-Agent). Applied to the page's own
  // stream requests while that channel plays; null clears them.
  ipcMain.handle('tv-playlist', (_, url) => loadPlaylist(url))

  // "What film is this?" — frames come from the page (a picture, a file, the player) or
  // are taken from a link here; Yandex's image search names the film.
  ipcMain.handle('movie-find', async (_, req) => {
    let frames
    if (req?.link) {
      const link = String(req.link).trim()
      if (!/^https?:\/\/\S+$/i.test(link)) {
        throw new Error('Нужна ссылка, которая начинается с http:// или https://')
      }
      frames = await framesFromLink(link, {
        ytDlpPath,
        ffmpegPath,
        userAgent: BROWSER_UA,
        extraArgs: instagramArgs(link)
      })
    } else {
      frames = (req?.frames || []).map((b) => Buffer.from(b))
    }
    if (!frames.length) throw new Error('Не удалось получить кадр')
    return findFilmInFrames(frames)
  })

  ipcMain.handle('tv-probe', (_, items) => probeStreams(items, BROWSER_UA))

  // ---- the player's extras: subtitles, screenshots, clips, recordings
  ipcMain.handle('subs-fetch', async (_, url) => {
    if (!/^https?:\/\//i.test(String(url || ''))) throw new Error('bad subtitles link')
    const res = await net.fetch(url, {
      headers: { 'User-Agent': BROWSER_UA },
      signal: AbortSignal.timeout(30000)
    })
    if (!res.ok) throw new Error('Субтитры не загрузились: ' + res.status)
    return (await res.text()).slice(0, 4 * 1024 * 1024)
  })
  ipcMain.handle('capture-save', (_, bytes, title) => saveScreenshot(bytes, title))
  ipcMain.handle('show-in-folder', (_, file) => showInFolder(file))
  let jobCount = 0
  ipcMain.handle('clip-save', async (event, req) => {
    const job = {
      id: 'j' + ++jobCount,
      title: String(req?.title || ''),
      format: req?.format || 'mp4',
      percent: 0,
      state: 'working'
    }
    let sentAt = 0
    const send = (force) => {
      if (!force && Date.now() - sentAt < 300) return
      sentAt = Date.now()
      if (!event.sender.isDestroyed()) event.sender.send('clip-progress', { ...job })
    }
    send(true)
    try {
      job.file = await saveClip(
        {
          ...req,
          userAgent: req?.userAgent || BROWSER_UA,
          // a TV channel's own Referer / User-Agent
          ...(req?.live && tvSession
            ? {
                referrer: tvSession.referrer || req.referrer,
                userAgent: tvSession.userAgent || BROWSER_UA
              }
            : {})
        },
        ffmpegPath,
        (percent) => {
          job.percent = Math.round(percent)
          send(false)
        }
      )
      job.state = 'done'
      job.percent = 100
      send(true)
      return job.file
    } catch (e) {
      job.state = 'failed'
      job.error = String(e?.message || e)
      send(true)
      throw e
    }
  })
  const recordingsChanged = () => toMain('rec-update', listRecordings())
  ipcMain.handle('rec-start', (_, req) =>
    startRecording(
      {
        url: String(req?.url || ''),
        title: req?.title,
        referrer: req?.referrer || '',
        userAgent: req?.userAgent || BROWSER_UA
      },
      ffmpegPath,
      recordingsChanged
    )
  )
  ipcMain.handle('rec-stop', (_, id) => stopRecording(id))
  ipcMain.handle('rec-list', () => listRecordings())
  ipcMain.handle('rec-forget', (_, id) => {
    forgetRecording(id)
    recordingsChanged()
  })

  // what is on a TV channel now and next: the playlist's own guide, or the country's
  ipcMain.handle('tv-guide', (_, req) =>
    guideFor({
      url: req?.url || countryGuideUrl(req?.code),
      tvgId: req?.tvgId || '',
      name: req?.name || ''
    })
  )

  // ---- the floating player
  ipcMain.handle('pip-open', (_, payload) => {
    if (!mainWin) return
    openPip(payload, {
      mainWindow: mainWin,
      preload: join(__dirname, '../preload/index.js'),
      load: loadPage
    })
  })
  ipcMain.on('pip-state', (_, state) => pipState(state))
  ipcMain.on('pip-back', (_, state) => mainWin && pipBack(state, mainWin))
  ipcMain.on('pip-close', () => closePip())

  const fetchCandidates = createRecommender(ytDlpPath, BROWSER_UA)
  ipcMain.handle('rec-fetch', (_, req) => fetchCandidates(req))

  // ---- the phone remote (home network + internet link)
  const remoteHandlers = {
    command: (command) => toMain('remote-cmd', command),
    search: (q) => fetchCandidates({ kind: 'search', q, limit: 24 })
  }
  ipcMain.handle('remote-start', () => startRemote(remoteHandlers))
  ipcMain.handle('remote-stop', () => stopRemote(true))
  ipcMain.handle('remote-status', async () =>
    remoteStatus().on ? { ...(await startRemote(remoteHandlers)), ...remoteStatus() } : null
  )
  ipcMain.handle('remote-reset', () => resetPairing(remoteHandlers))
  ipcMain.on('remote-state', (_, state) => setRemoteState(state))
  ipcMain.on('remote-lists', (_, lists) => setRemoteLists(lists))
  resumeRemote(remoteHandlers)

  ipcMain.handle('vk-search', (_, query, offset) => vkSearch(query, Number(offset) || 0))

  ipcMain.handle('tv-session', (_, headers) => {
    tvSession = headers
      ? { referrer: headers.referrer || '', userAgent: headers.userAgent || '' }
      : null
  })

  ipcMain.handle('yt-play', (_, url, format) => {
    return new Promise((resolve) => {
      execFile(
        ytDlpPath,
        ytDlpArgs(url, '-f', pickFormat(format), '-J'),
        { maxBuffer: 1024 * 1024 * 64 },
        (err, stdout, stderr) => {
          const errorMsg = (stderr && String(stderr).trim()) || (err && err.message) || ''
          let info = null
          try {
            info = JSON.parse(stdout)
          } catch {
            // no JSON: yt-dlp failed, errorMsg says why
          }
          if (info) {
            resolve(playInfo(info))
            return
          }
          resolve(
            liveNotStarted(errorMsg) || {
              success: false,
              error: 'Не удалось получить видео',
              detailing: errorMsg
            }
          )
        }
      )
    })
  })

  ipcMain.handle('download', (event, url, quality) => {
    if (!/^\d{3,4}$/.test(String(quality))) throw new Error('Неверное качество: ' + quality)
    const output = join(app.getPath('downloads'), `%(title)s [${quality}p].%(ext)s`)
    const h = quality
    const format = `bv*[vcodec^=avc1][height<=${h}]+ba[acodec^=mp4a]/b[height<=${h}]/bv*[height<=${h}]+ba/b`

    return new Promise((resolve, reject) => {
      const download = spawn(
        ytDlpPath,
        ytDlpArgs(
          url,
          '--ffmpeg-location',
          ffmpegPath,
          '-f',
          format,
          '--merge-output-format',
          'mp4',
          '--newline',
          '-o',
          output
        )
      )

      download.stdout.on('data', (data) => {
        const match = data.toString().match(/(\d+\.?\d*)%/)
        if (match) event.sender.send('download-progress', Number(match[1]))
      })

      // keep the end of stderr to explain a failure
      let stderr = ''
      download.stderr.on('data', (data) => {
        stderr = (stderr + data.toString()).slice(-2000)
      })

      download.on('error', reject)
      download.on('close', (code) => {
        if (code === 0) resolve({ success: true, message: 'Видео скачано' })
        else reject(new Error(stderr.trim().split('\n').pop() || 'yt-dlp exited with ' + code))
      })
    })
  })
}

function createWindow() {
  const mainWindow = (mainWin = new BrowserWindow({
    width: 1024,
    height: 700,
    show: false,
    frame: false,
    autoHideMenuBar: false,
    resizable: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: true
    }
  }))

  BROWSER_UA = toPlainChromeUA(mainWindow.webContents.getUserAgent())
  mainWindow.webContents.setUserAgent(BROWSER_UA)
  session.defaultSession.setUserAgent(BROWSER_UA)

  // microphone (song recognition) for the app page only, never for the scraped sites
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const ours = webContents.id === mainWindow.webContents.id
    callback(ours && (permission === 'media' || permission === 'display-capture'))
  })

  // Song recognition listens to what the computer is playing (Windows loopback),
  // so it works with headphones too. getDisplayMedia insists on a video source;
  // the page drops that track at once. Without loopback support (macOS/Linux)
  // the request fails and the page falls back to the microphone.
  session.defaultSession.setDisplayMediaRequestHandler(
    async (request, callback) => {
      try {
        if (request.frame?.processId !== mainWindow.webContents.mainFrame.processId)
          throw new Error()
        const [screen] = await desktopCapturer.getSources({ types: ['screen'] })
        callback({ video: screen, audio: 'loopback' })
      } catch {
        callback({})
      }
    },
    { useSystemPicker: false }
  )

  // Stream hosts don't send CORS headers, but the <video>/<audio> elements use
  // crossorigin="anonymous" so the equalizer can read their audio. Add the
  // headers to media responses and drop the Origin the hosts would reject.
  const CORS_URL_RE = new RegExp(
    [
      '\\.(m3u8|ts|mp4|m4s|mpd|webm|aac|m4a)(\\?|#|$)',
      'googlevideo\\.com',
      'rutube\\.(ru|cloud)',
      'rtbcdn\\.ru',
      'mycdn\\.me',
      'vkuservideo',
      'vkvideo',
      'vk-cdn',
      'userapi\\.com',
      'okcdn\\.ru',
      'my\\.mail\\.ru'
    ].join('|'),
    'i'
  )
  // TV streams have no common URL shape, so while a channel plays every media/XHR
  // request of the app page (not of the scraping webview) is treated as stream media.
  const isTvRequest = (details) =>
    !!tvSession &&
    (details.webContentsId === mainWindow.webContents.id ||
      details.webContentsId === pipContentsId()) &&
    (details.resourceType === 'media' || details.resourceType === 'xhr')
  const isStreamMedia = (details) => {
    const k = details.resourceType
    return (
      isTvRequest(details) ||
      ((k === 'media' || k === 'xhr' || k === 'other' || k === 'mainFrame') &&
        CORS_URL_RE.test(details.url))
    )
  }

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (!isStreamMedia(details)) {
      callback({})
      return
    }
    const headers = details.responseHeaders || {}
    for (const key of Object.keys(headers)) {
      if (/^access-control-allow-/i.test(key)) delete headers[key]
    }
    headers['Access-Control-Allow-Origin'] = ['*']
    headers['Access-Control-Allow-Headers'] = ['*']
    headers['Access-Control-Allow-Methods'] = ['GET,HEAD,OPTIONS']
    callback({ responseHeaders: headers })
  })

  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    if (!isStreamMedia(details)) {
      callback({})
      return
    }
    const h = details.requestHeaders || {}
    delete h.Origin
    delete h.origin
    if (isTvRequest(details)) {
      if (tvSession.userAgent) h['User-Agent'] = tvSession.userAgent
      if (tvSession.referrer) {
        h.Referer = tvSession.referrer
        try {
          h.Origin = new URL(tvSession.referrer).origin
        } catch {
          // not a URL: the Referer alone has to do
        }
      }
    }
    callback({ requestHeaders: h })
  })

  mainWindow.on('maximize', () => mainWindow.webContents.send('window-maximized-change', true))
  mainWindow.on('unmaximize', () => mainWindow.webContents.send('window-maximized-change', false))

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  loadPage(mainWindow)
  mainWindow.on('closed', () => {
    closePip()
    stopRemote()
    mainWin = null
  })
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.electron')
  initInstagram()

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  registerIpc()
  createWindow()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// recordings in progress are finished properly
app.on('before-quit', () => stopAllRecordings())

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

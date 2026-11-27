import { app, shell, BrowserWindow, ipcMain, session, nativeImage, desktopCapturer } from 'electron'
import { execFile, spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { loadChannels, loadPlaylist } from './tv'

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
  return ['--user-agent', BROWSER_UA, '--no-playlist', '--no-warnings', ...options, '--', url]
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
    master: master ? master.url : null,
    video: v?.url || '',
    audio: a?.url || '',
    ladder,
    ladderAudio: audioOnly?.url || '',
    title: info.title || '',
    userAgent: BROWSER_UA
  }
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

  // Song recognition through Shazam's own key-less endpoint. The page computes the
  // audio fingerprint (lib/shazamSignature.js); only that goes over the network.
  ipcMain.handle('shazam-recognize', async (_, signature) => {
    if (!signature || typeof signature.uri !== 'string') throw new Error('Пустая запись')
    const res = await fetch(
      `https://amp.shazam.com/discovery/v5/ru/RU/iphone/-/tag/${randomUUID().toUpperCase()}/${randomUUID().toUpperCase()}` +
        '?sync=true&webv3=true&sampling=true&connected=&shazamapiversion=v3&sharehub=true' +
        '&hubv5minorversion=v5.1&hidelb=true&video=v3',
      {
        method: 'POST',
        signal: AbortSignal.timeout(20000),
        headers: {
          'Content-Type': 'application/json',
          Accept: '*/*',
          'X-Shazam-Platform': 'IPHONE',
          'X-Shazam-AppVersion': '14.1.0',
          'Accept-Language': 'ru',
          'User-Agent': 'Shazam/3685 CFNetwork/1197 Darwin/20.0.0'
        },
        body: JSON.stringify({
          timezone: 'Europe/Moscow',
          signature: { uri: signature.uri, samplems: signature.samplems },
          timestamp: Date.now(),
          context: {},
          geolocation: {}
        })
      }
    )
    if (!res.ok) throw new Error('Shazam HTTP ' + res.status)
    const json = await res.json()
    const track = json.track
    if (!track || !json.matches?.length) return null
    return {
      title: track.title || '',
      artist: track.subtitle || '',
      cover: track.images?.coverart || ''
    }
  })

  ipcMain.handle('tv-channels', (event) =>
    loadChannels(() => {
      if (!event.sender.isDestroyed()) event.sender.send('tv-updated')
    })
  )

  // Headers a TV channel wants (Referer / User-Agent). Applied to the page's own
  // stream requests while that channel plays; null clears them.
  ipcMain.handle('tv-playlist', (_, url) => loadPlaylist(url))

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
  const mainWindow = new BrowserWindow({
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
  })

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
    details.webContentsId === mainWindow.webContents.id &&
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

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.electron')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  registerIpc()
  createWindow()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

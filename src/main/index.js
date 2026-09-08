import { app, shell, BrowserWindow, ipcMain, session } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'

const isDev = is.dev

// The player uses a separate <audio> element for videos whose stream is split
// into video-only + audio-only tracks; it must be able to start without a fresh
// user gesture (getStream is async, so the click gesture is already spent).
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

const getBinPath = () => {
  if (is.dev) {
    return join(__dirname, '../../resources')
  }

  
  return join(process.resourcesPath, 'app.asar.unpacked', 'resources')
}


const binPath = getBinPath()

const ytDlpPath = join(binPath, 'yt-dlp.exe')
const ffmpegPath = join(binPath, 'ffmpeg.exe')

// Some Google video CDNs reply with HTTP 500 for User-Agent strings they don't
// recognise (anything containing an "Electron/" token, a stale Chrome version,
// or a malformed string). The streaming URLs yt-dlp extracts are also bound to
// the UA used at extraction time, so the renderer's <video> element and yt-dlp
// MUST send the exact same UA. We derive a plain Chrome UA from Electron's real
// one (keeping the real Chromium version) and use it everywhere.
let BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'

function toPlainChromeUA(ua) {
  return String(ua || BROWSER_UA)
    .replace(/\sElectron\/\S+/i, '')
    .replace(/\s\S+\/\S+(?=\sChrome\/)/, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

const { execFile, spawn } = require('child_process')
function createWindow() {
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    width: 1024,
    height: 700,
    show: false,
    frame: false,
    autoHideMenuBar: false,
    resizable: true,
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#202020",
      symbolColor: "#ffffff",
      height: 32,
    },
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: true,
    
    }
  })

  // Force a plain Chrome UA (no "Electron/" token) for every request the app and
  // its <webview> make, and reuse the exact same string for yt-dlp below.
  BROWSER_UA = toPlainChromeUA(mainWindow.webContents.getUserAgent())
  mainWindow.webContents.setUserAgent(BROWSER_UA)
  session.defaultSession.setUserAgent(BROWSER_UA)

  // Non-YouTube sources (Rutube, VK, live streams, ...) are HLS-only, so the
  // renderer plays them through hls.js, which fetches the manifest and segments
  // with XHR from the app origin. Video CDNs and some search APIs send no CORS
  // headers, which would block those reads. Add permissive CORS headers to
  // streaming/search responses (matched by URL, so the <webview> pages that load
  // normal HTML/JS are untouched).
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
  const isStreamMedia = (details) => {
    const k = details.resourceType
    return (
      (k === 'media' || k === 'xhr' || k === 'other' || k === 'mainFrame') &&
      CORS_URL_RE.test(details.url)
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

  // <video crossorigin="anonymous"> (needed so the equalizer can read audio data)
  // makes Chromium send an Origin header. Some CDNs — VK's okcdn.ru especially —
  // reply 400 to any request carrying Origin. Strip it for stream requests; the
  // response still gets a permissive ACAO injected above, so CORS stays satisfied.
  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    if (!isStreamMedia(details)) {
      callback({})
      return
    }
    const h = details.requestHeaders || {}
    delete h.Origin
    delete h.origin
    callback({ requestHeaders: h })
  })

  ipcMain.on('window-minimize', () => {
    BrowserWindow.getFocusedWindow()?.minimize();
  })

  ipcMain.on('window-maximize', () => {
    const win = BrowserWindow.getFocusedWindow()
    
    if (win.isMaximizable()) {
      win.unmaximize()
    } else {
      win.maximize()
    }
  })

  ipcMain.on('window-close', () => {
    BrowserWindow.getFocusedWindow()?.close()
  })

  // Site search APIs (e.g. Rutube) reject cross-site browser fetches (they see
  // Origin / Sec-Fetch-Site: cross-site and return 403). Doing the request from
  // the main process sends none of those headers, so it succeeds.
  ipcMain.handle('api-search', async (_, apiUrl) => {
    let origin = ''
    try { origin = new URL(apiUrl).origin } catch (e) { /* noop */ }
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


  ipcMain.handle('yt-info', async (_, url) => {
  return new Promise((resolve, reject) => {

    execFile(
      ytDlpPath,
      ['--user-agent', BROWSER_UA, '--no-playlist', '--no-warnings', '-J', url],
      { maxBuffer: 1024 * 1024 * 64 },
      (err, stdout) => {

        if (err) {
          reject(err)
          return
        }

        try {
          const data = JSON.parse(stdout)
          resolve(data)
        } catch (e) {
          reject(e)
        }

      }
    )

  })
})

 // YouTube: no reliable pre-merged format, so take the best separate video +
 // audio (H.264 / AAC first) -> "-g" prints video on line 1, audio on line 2.
 // Rutube / live: falls through to "b" -> one .m3u8 URL, played via hls.js.
 // A site config may override this (e.g. VK wants plain muxed "b").
 const DEFAULT_STREAM_FORMAT =
   'bv*[vcodec^=avc1][height<=1080]+ba[acodec^=mp4a]/b[height<=1080]/bv*[height<=1080]+ba/b'

 ipcMain.handle('yt-stream', async (_, url, format) => {
  return new Promise((resolve) => {

    execFile(
      ytDlpPath,
      [
        '--user-agent', BROWSER_UA,
        '--no-playlist',
        '--no-warnings',
        '-f',
        (typeof format === 'string' && format.trim()) || DEFAULT_STREAM_FORMAT,
        '-g',
        url
      ],
      { maxBuffer: 1024 * 1024 * 20 },
      (err, stdout, stderr) => {

        const errorMsg =
          (stderr && String(stderr).trim()) || (err && err.message) || ''

        const lines = String(stdout || '')
          .trim()
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)

        if (!lines.length) {
          if (/live event will begin|premieres in|live event/i.test(errorMsg)) {
            return resolve({
              success: false,
              error: 'Трансляция ещё не началась',
              isLiveScheduled: true,
              message: errorMsg.match(/will begin in (.*)/)?.[1] || 'Скоро начнётся'
            })
          }
          return resolve({
            success: false,
            error: 'Не удалось получить видео',
            detailing: errorMsg
          })
        }

        resolve({
          success: true,
          video: lines[0],
          audio: lines[1] || '',
          userAgent: BROWSER_UA
        })

      }
    )

  })
})

ipcMain.handle('download', async (event, url, quality) => {

  return new Promise((resolve, reject) => {

    const output = join(
      app.getPath('downloads'),
      `%(title)s${quality}.%(ext)s`
    )

    const args = [
      '--user-agent',
      BROWSER_UA,
      '--no-playlist',
      '--ffmpeg-location',
      ffmpegPath,
      '-f',
      // Progressive/DASH mp4 first (YouTube), then any best <= quality, then a
      // muxed HLS rendition (Rutube / VK) which ffmpeg remuxes to mp4.
      `bv*[vcodec^=avc1][height<=${quality}]+ba[acodec^=mp4a]/b[height<=${quality}]/bv*[height<=${quality}]+ba/b`,
      '--merge-output-format',
      'mp4',
      '--newline',
      '-o',
      output,
      url
    ]


    const download = spawn(
      ytDlpPath,
      args
    )


    download.stdout.on('data', (data) => {

      const text = data.toString()
      const match = text.match(/(\d+\.?\d*)%/)


      if(match){
        const percent = Number(match[1])
        event.sender.send(
          'download-progress',
          percent
        )

      }
    })

    download.stderr.on('data', (data) => {
        data.toString()
    })


    download.on('close', (code) => {

      if(code === 0){

        resolve({
          success: true,
          message: 'Видео скачано'
        })

      } else {

        reject(
          new Error('Download failed')
        )

      }

    })


  })

})



  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(() => {
  // Set app user model id for windows
  electronApp.setAppUserModelId('com.electron')

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // IPC test
  ipcMain.on('ping', () => console.log('pong'))

  createWindow()

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and require them here.

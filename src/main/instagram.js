import { app, BrowserWindow, session } from 'electron'
import { existsSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'

// Instagram shows most reels only to people who are logged in. The user logs in to their
// own account in an app window (its own cookie jar), and yt-dlp then opens Instagram
// links with those cookies (its documented --cookies option). Nothing else is stored.

const PARTITION = 'persist:instagram'
const cookieFile = () => join(app.getPath('userData'), 'instagram-cookies.txt')
const jar = () => session.fromPartition(PARTITION)

export const isInstagram = (url) => /^https?:\/\/([a-z0-9-]+\.)*instagram\.com\//i.test(url)

// a link that Instagram did not show because nobody is logged in
export const needsInstagramLogin = (url, errorText) =>
  isInstagram(url) &&
  /empty media response|login required|requires? (a )?log|cookies|rate-limit|not available/i.test(
    errorText || ''
  )

export const INSTAGRAM_LOGIN = 'INSTAGRAM_LOGIN'

async function sessionCookies() {
  return (await jar().cookies.get({})).filter((c) => /instagram\.com$/i.test(c.domain || ''))
}

// writes the window's cookies as a Netscape cookies.txt for yt-dlp
async function exportCookies() {
  const cookies = await sessionCookies()
  if (!cookies.some((c) => c.name === 'sessionid')) {
    rmSync(cookieFile(), { force: true })
    return false
  }
  const lines = ['# Netscape HTTP Cookie File']
  for (const c of cookies) {
    const domain =
      c.domain.startsWith('.') || !c.hostOnly ? '.' + c.domain.replace(/^\./, '') : c.domain
    lines.push(
      [
        domain,
        domain.startsWith('.') ? 'TRUE' : 'FALSE',
        c.path || '/',
        c.secure ? 'TRUE' : 'FALSE',
        Math.floor(c.expirationDate || Date.now() / 1000 + 86400 * 30),
        c.name,
        c.value
      ].join('\t')
    )
  }
  writeFileSync(cookieFile(), lines.join('\n') + '\n', { mode: 0o600 })
  return true
}

// extra yt-dlp arguments for a link: the cookies, when it is Instagram and the user is in
export function instagramArgs(url) {
  return isInstagram(url) && existsSync(cookieFile()) ? ['--cookies', cookieFile()] : []
}

export const instagramLoggedIn = () => existsSync(cookieFile())

// refresh the cookie file at start (Instagram rotates some cookies)
export function initInstagram() {
  exportCookies().catch(() => {})
}

let loginWin = null

// opens instagram.com in a window; resolves true once the user is logged in,
// false if they close the window first
export function instagramLogin(parent, userAgent) {
  if (loginWin && !loginWin.isDestroyed()) {
    loginWin.focus()
    return Promise.resolve(false)
  }
  return new Promise((resolve) => {
    let done = false
    const finish = (ok) => {
      if (done) return
      done = true
      clearInterval(timer)
      if (loginWin && !loginWin.isDestroyed()) loginWin.close()
      loginWin = null
      resolve(ok)
    }
    loginWin = new BrowserWindow({
      width: 460,
      height: 720,
      parent: parent || undefined,
      title: 'Вход в Instagram',
      autoHideMenuBar: true,
      backgroundColor: '#000000',
      webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true }
    })
    loginWin.webContents.setUserAgent(userAgent)
    loginWin.loadURL('https://www.instagram.com/accounts/login/')
    // logged in once the session cookie appears
    const timer = setInterval(async () => {
      try {
        if (await exportCookies()) finish(true)
      } catch {
        // try again on the next tick
      }
    }, 1000)
    loginWin.on('closed', () => {
      loginWin = null
      exportCookies()
        .then((ok) => finish(ok))
        .catch(() => finish(false))
    })
  })
}

export async function instagramLogout() {
  await jar().clearStorageData()
  rmSync(cookieFile(), { force: true })
}

// When yt-dlp cannot read a reel even with the login, the reel is opened the way a
// browser would show it to the user: a hidden window with their session plays it (muted),
// and the video files Instagram loads for it are collected. Resolves with their URLs.
export async function instagramMediaUrls(link, userAgent, timeoutMs = 25000) {
  const ses = jar()
  const filter = { urls: ['*://*.cdninstagram.com/*', '*://*.fbcdn.net/*'] }
  const urls = new Set()
  // DASH pieces carry byte ranges; without them the URL gives the whole track
  const whole = (u) => {
    try {
      const url = new URL(u)
      url.searchParams.delete('bytestart')
      url.searchParams.delete('byteend')
      return url.toString()
    } catch {
      return u
    }
  }
  ses.webRequest.onCompleted(filter, (d) => {
    if (
      /\.mp4(\?|$)/i.test(d.url) ||
      /video\//i.test(d.responseHeaders?.['content-type']?.[0] || '')
    ) {
      urls.add(whole(d.url))
    }
  })
  const win = new BrowserWindow({
    show: false,
    width: 480,
    height: 860,
    webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true }
  })
  win.webContents.setAudioMuted(true)
  win.webContents.setUserAgent(userAgent)
  try {
    await win.loadURL(link).catch(() => {})
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
      await new Promise((r) => setTimeout(r, 800))
      const direct = await win.webContents
        .executeJavaScript(
          `[...document.querySelectorAll('video')].map((v) => { v.muted = true; v.play().catch(() => {}); return v.currentSrc || v.src }).filter((s) => s && !s.startsWith('blob:'))`,
          true
        )
        .catch(() => [])
      direct.forEach((u) => urls.add(whole(u)))
      if (urls.size >= 2 && Date.now() - start > 5000) break
    }
  } finally {
    ses.webRequest.onCompleted(filter, null)
    if (!win.isDestroyed()) win.destroy()
  }
  return [...urls]
}

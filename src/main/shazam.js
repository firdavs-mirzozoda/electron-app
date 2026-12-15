import { execFile } from 'child_process'
import { existsSync, statSync } from 'fs'
import { randomUUID } from 'crypto'
// The fingerprint is plain JavaScript shared with the page (which uses it for the
// microphone / system sound); here it fingerprints the sound of a video from a link.
import { shazamSignature } from '../renderer/src/lib/shazamSignature'
import {
  INSTAGRAM_LOGIN,
  instagramLoggedIn,
  instagramMediaUrls,
  isInstagram,
  needsInstagramLogin
} from './instagram'

// Song recognition through Shazam's own key-less endpoint: only the fingerprint is sent.
// signature: { uri, samplems }. Resolves with { title, artist, cover } or null.
// Shazam answers 429 when this internet address asked too often. Retrying only makes the
// block longer, so after a 429 nothing is sent until a cool-down passes (1 min, doubling on
// each refusal in a row, at most 10 min), and lookups are spaced out by 1.5 s.
const MIN_GAP_MS = 1500
let nextSlot = 0
let blockedUntil = 0
let strikes = 0
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function coolDownError() {
  const s = Math.ceil((blockedUntil - Date.now()) / 1000)
  const when = s >= 90 ? `${Math.ceil(s / 60)} мин` : `${s} с`
  return new Error(
    `Shazam временно ограничил запросы с этого интернета. Попробуй через ${when} — приложение пока ничего не отправляет, чтобы ограничение не продлилось.`
  )
}

export async function shazamLookup(signature) {
  if (!signature || typeof signature.uri !== 'string') throw new Error('Пустая запись')
  if (Date.now() < blockedUntil) throw coolDownError()
  const wait = nextSlot - Date.now()
  nextSlot = Math.max(Date.now(), nextSlot) + MIN_GAP_MS
  if (wait > 0) await sleep(wait)
  const res = await shazamRequest(signature)
  if (res.status === 429) {
    const asked = Number(res.headers.get('retry-after')) * 1000
    strikes++
    blockedUntil = Date.now() + Math.min(Math.max(asked || 0, 60000 * 2 ** (strikes - 1)), 600000)
    throw coolDownError()
  }
  strikes = 0
  if (!res.ok) throw new Error('Shazam HTTP ' + res.status)
  const json = await res.json()
  const track = json.track
  if (!track || !json.matches?.length) return null
  return {
    title: track.title || '',
    artist: track.subtitle || '',
    cover: track.images?.coverart || ''
  }
}

function shazamRequest(signature) {
  return fetch(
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
}

const run = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(file, args, options, (err, stdout, stderr) => {
      if (err) {
        err.stderr = String(stderr || '')
        reject(err)
      } else resolve(stdout)
    })
  })

const SAMPLE_RATE = 16000
const CLIP_SECONDS = 12

// The song in a video behind a link (YouTube, TikTok, Instagram, VK, Rutube...): yt-dlp
// finds the sound stream, ffmpeg reads 12 seconds of it straight from the network (nothing
// is downloaded in full), and the fingerprint goes to Shazam. A long video is tried at a
// few points, since it may start with talk or silence. Resolves with the track or null.
export async function songFromLink(link, { ytDlpPath, ffmpegPath, userAgent, extraArgs = [] }) {
  let info
  try {
    const out = await run(
      ytDlpPath,
      [
        '--user-agent',
        userAgent,
        '--no-playlist',
        '--no-warnings',
        ...extraArgs,
        '-f',
        'bestaudio[abr<=160]/bestaudio/worst',
        '-J',
        '--',
        link
      ],
      { maxBuffer: 1024 * 1024 * 64, timeout: 90000 }
    )
    info = JSON.parse(out)
  } catch (e) {
    const why = (e.stderr || e.message || '').match(/ERROR:\s*(.+)/)?.[1] || ''
    if (isInstagram(link)) return songFromInstagram(link, why, { ffmpegPath, userAgent })
    throw new Error('Не удалось открыть ссылку' + (why ? ': ' + why.slice(0, 160) : ''))
  }

  const streamUrl = info.url || info.requested_formats?.find((f) => f.acodec !== 'none')?.url
  if (!streamUrl) throw new Error('В этом видео не нашлось звука')
  const headers = Object.entries(info.http_headers || {})
    .map(([k, v]) => `${k}: ${v}\r\n`)
    .join('')
  return listen(streamUrl, Number(info.duration) || 0, ffmpegPath, headers)
}

// Instagram reels yt-dlp could not read: ask for a login, or, logged in, take the sound
// from the video the reel page itself loads (see instagramMediaUrls).
async function songFromInstagram(link, why, { ffmpegPath, userAgent }) {
  if (!instagramLoggedIn()) {
    if (needsInstagramLogin(link, why)) throw new Error(INSTAGRAM_LOGIN)
    throw new Error('Не удалось открыть ссылку' + (why ? ': ' + why.slice(0, 160) : ''))
  }
  const urls = await instagramMediaUrls(link, userAgent)
  if (!urls.length) {
    throw new Error(
      'Instagram не показал это видео даже после входа. Проверь, что ссылка открывается в браузере.'
    )
  }
  const headers = `User-Agent: ${userAgent}\r\nReferer: https://www.instagram.com/\r\n`
  // every piece of one reel has the same sound: the first one that has sound decides
  for (const url of urls.slice(0, 6)) {
    try {
      return await listen(url, 0, ffmpegPath, headers)
    } catch (e) {
      if (/Shazam/.test(e.message)) throw e
      // a video-only track or an expired piece: try the next one
    }
  }
  throw new Error('Не удалось получить звук из видео Instagram')
}

// A song in an audio or video file on this computer. ffmpeg reads any format and only the
// few seconds it needs, so a big film is no problem.
export async function songFromFile(file, { ffmpegPath }) {
  if (!file || !existsSync(file) || !statSync(file).isFile()) {
    throw new Error('Файл не найден')
  }
  // ffmpeg with no output says what is in the file (and exits with an error): the length
  let duration = 0
  try {
    await run(ffmpegPath, ['-hide_banner', '-i', file], { timeout: 30000 })
  } catch (e) {
    const m = String(e.stderr || '').match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
    if (m) duration = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
    else if (
      /Invalid data|could not find codec|does not contain any stream/i.test(e.stderr || '')
    ) {
      throw new Error('Это не аудио и не видео, или формат не поддерживается')
    }
  }
  return listen(file, duration, ffmpegPath, '')
}

// Twelve seconds of sound from a stream or a file, at a few points if it is long, until
// Shazam names the song. Resolves with { title, artist, cover, at } or null.
async function listen(input, duration, ffmpegPath, headers) {
  const starts =
    duration > CLIP_SECONDS * 3 ? [0.35, 0.12, 0.65].map((at) => Math.floor(duration * at)) : [0]

  let heardSomething = false
  for (const start of starts) {
    let pcm
    try {
      pcm = await run(
        ffmpegPath,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          ...(headers ? ['-headers', headers] : []),
          '-ss',
          String(start),
          '-t',
          String(CLIP_SECONDS),
          '-i',
          input,
          '-vn',
          '-ac',
          '1',
          '-ar',
          String(SAMPLE_RATE),
          '-f',
          's16le',
          'pipe:1'
        ],
        { encoding: 'buffer', maxBuffer: 1024 * 1024 * 16, timeout: 90000 }
      )
    } catch (e) {
      console.warn('song: audio at', start, 'failed:', String(e.stderr || e.message).slice(-200))
      continue
    }
    // copy into an aligned buffer: 16-bit samples
    const bytes = pcm.length & ~1
    const samples = new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + bytes))
    if (samples.length < SAMPLE_RATE * 3) continue
    const signature = shazamSignature(samples)
    if (signature.peaks < 10) continue // silence
    heardSomething = true
    const track = await shazamLookup(signature)
    if (track) return { ...track, at: start }
  }
  if (!heardSomething) throw new Error('Не удалось получить звук: тишина или нет звуковой дорожки')
  return null
}

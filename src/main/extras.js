import { app, shell } from 'electron'
import { execFile, spawn } from 'child_process'
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'

// Things the player saves to disk: screenshots (Pictures\Media Player), clips and TV
// recordings (Videos\Media Player). ffmpeg does the video work.

const safeName = (s) =>
  String(s || 'media')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'media'

function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`
}

function folder(kind) {
  const dir = join(app.getPath(kind), 'Media Player')
  mkdirSync(dir, { recursive: true })
  return dir
}

const run = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(file, args, options, (err, stdout, stderr) => {
      if (err) {
        err.message =
          String(stderr || err.message)
            .trim()
            .split('\n')
            .pop() || err.message
        reject(err)
      } else resolve(stdout)
    })
  })

// what a stream server wants to see; ffmpeg's own user agent is often refused
function headerArgs({ userAgent, referrer }) {
  const args = []
  if (userAgent) args.push('-user_agent', userAgent)
  if (referrer) args.push('-headers', `Referer: ${referrer}\r\n`)
  return args
}

export function saveScreenshot(bytes, title) {
  const file = join(folder('pictures'), `${safeName(title)} ${stamp()}.png`)
  writeFileSync(file, Buffer.from(bytes))
  return file
}

export function showInFolder(file) {
  if (typeof file === 'string' && existsSync(file)) shell.showItemInFolder(file)
}

// A piece of what is playing: from `start` (a video) or from now on (live TV), `duration`
// seconds long, as an MP4, an animated GIF or the sound alone (MP3). The video may come
// with a separate sound track. Up to 20 minutes (a GIF: 30 seconds).
// ffmpeg with -progress: calls onTime(seconds done) as it goes
function runWithProgress(ffmpegPath, args, timeoutMs, onTime) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { windowsHide: true })
    let errText = ''
    let buffer = ''
    const timer = setTimeout(() => proc.kill(), timeoutMs)
    proc.stdout.on('data', (d) => {
      buffer += d
      const lines = buffer.split('\n')
      buffer = lines.pop()
      for (const line of lines) {
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line.trim())
        if (m) onTime(Number(m[1]) / 1e6)
      }
    })
    proc.stderr.on('data', (d) => (errText = (errText + d).slice(-600)))
    proc.on('error', reject)
    proc.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error(errText.trim().split('\n').pop() || 'ffmpeg ' + code))
    })
  })
}

// onProgress(0..100) while the file is being made
export async function saveClip(req, ffmpegPath, onProgress = () => {}) {
  const gif = req.format === 'gif'
  const mp3 = req.format === 'mp3'
  const duration = Math.min(gif ? 30 : 1200, Math.max(1, Number(req.duration) || 10))
  const input = (url) => [
    ...headerArgs(req),
    ...(req.live || !(req.start > 0) ? [] : ['-ss', String(Math.floor(req.start))]),
    '-t',
    String(duration),
    '-i',
    url
  ]
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-nostats',
    '-progress',
    'pipe:1',
    ...input(req.video)
  ]
  if (req.audio && !gif) args.push(...input(req.audio))

  const ext = gif ? 'gif' : mp3 ? 'mp3' : 'mp4'
  const file = join(folder(mp3 ? 'music' : 'videos'), `${safeName(req.title)} ${stamp()}.${ext}`)
  if (mp3) {
    args.push('-map', req.audio ? '1:a:0' : '0:a:0', '-vn', '-c:a', 'libmp3lame', '-q:a', '2', file)
  } else if (gif) {
    args.push(
      '-map',
      '0:v:0',
      '-vf',
      'fps=12,scale=480:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse',
      '-loop',
      '0',
      file
    )
  } else {
    args.push(
      '-map',
      '0:v:0',
      '-map',
      req.audio ? '1:a:0' : '0:a:0?',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-vf',
      "scale=-2:'min(720,ih)'",
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      file
    )
  }
  // a long piece re-encodes for a while
  onProgress(0)
  await runWithProgress(ffmpegPath, args, Math.max(240000, duration * 4000), (done) =>
    onProgress(Math.min(99, (done / duration) * 100))
  )
  onProgress(100)
  return file
}

/* ------------------------------------------------------------------ *
 *  Recording live TV: the stream is copied as it comes (no re-encoding)
 *  into a .ts file; when stopped it is repackaged into an .mp4.
 * ------------------------------------------------------------------ */
const recordings = new Map() // id -> { id, title, url, startedAt, file, state, proc }

export function listRecordings() {
  return [...recordings.values()].map(({ id, title, url, startedAt, file, state }) => ({
    id,
    title,
    url,
    startedAt,
    file,
    state
  }))
}

export function startRecording(req, ffmpegPath, onChange) {
  const existing = [...recordings.values()].find(
    (r) => r.url === req.url && r.state === 'recording'
  )
  if (existing) return existing.id
  const id = 'r' + Date.now().toString(36)
  const base = join(folder('videos'), `${safeName(req.title)} ${stamp()}`)
  const ts = base + '.ts'
  const proc = spawn(
    ffmpegPath,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      ...headerArgs(req),
      '-i',
      req.url,
      '-map',
      '0:v:0?',
      '-map',
      '0:a:0?',
      '-c',
      'copy',
      '-f',
      'mpegts',
      ts
    ],
    { windowsHide: true }
  )
  const rec = {
    id,
    title: req.title,
    url: req.url,
    startedAt: Date.now(),
    file: ts,
    state: 'recording',
    proc
  }
  recordings.set(id, rec)
  let errText = ''
  proc.stderr.on('data', (d) => (errText = (errText + d).slice(-400)))
  proc.on('exit', async () => {
    rec.proc = null
    if (!existsSync(ts)) {
      rec.state = 'failed'
      rec.error = errText.trim().split('\n').pop() || 'запись не началась'
      onChange()
      return
    }
    rec.state = 'saving'
    onChange()
    try {
      await run(
        ffmpegPath,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-i',
          ts,
          '-c',
          'copy',
          '-movflags',
          '+faststart',
          base + '.mp4'
        ],
        { timeout: 600000, windowsHide: true }
      )
      unlinkSync(ts)
      rec.file = base + '.mp4'
    } catch {
      // the .ts stays: it plays in most players
    }
    rec.state = 'done'
    onChange()
  })
  onChange()
  return id
}

export function stopRecording(id) {
  const rec = recordings.get(id)
  if (!rec?.proc) return
  // "q" lets ffmpeg finish the file properly; a stuck one is stopped after a while
  try {
    rec.proc.stdin.write('q')
  } catch {
    // stdin already closed
  }
  const proc = rec.proc
  setTimeout(() => {
    if (rec.proc === proc) proc.kill()
  }, 8000)
}

export function stopAllRecordings() {
  for (const rec of recordings.values()) if (rec.proc) stopRecording(rec.id)
}

export function forgetRecording(id) {
  const rec = recordings.get(id)
  if (rec && !rec.proc) recordings.delete(id)
}

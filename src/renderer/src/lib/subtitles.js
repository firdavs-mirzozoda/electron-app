// Subtitles: YouTube's json3 or WebVTT text -> [{ start, end, text }] in seconds, sorted.

function parseJson3(text) {
  const data = JSON.parse(text)
  const cues = []
  for (const ev of data.events || []) {
    if (!ev.segs || ev.tStartMs == null) continue
    const line = ev.segs
      .map((s) => s.utf8 || '')
      .join('')
      .replace(/\s*\n\s*/g, '\n')
      .trim()
    if (!line) continue
    const start = ev.tStartMs / 1000
    cues.push({ start, end: start + (ev.dDurationMs || 2000) / 1000, text: line })
  }
  return cues
}

const toSeconds = (t) => {
  const parts = t.replace(',', '.').split(':').map(Number)
  return parts.reduce((acc, n) => acc * 60 + n, 0)
}

function parseVtt(text) {
  const cues = []
  for (const block of text.replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n')
    const at = lines.findIndex((l) => l.includes('-->'))
    if (at < 0) continue
    const [from, to] = lines[at].split('-->').map((s) => s.trim().split(/\s+/)[0])
    const body = lines
      .slice(at + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ')
      .trim()
    if (body) cues.push({ start: toSeconds(from), end: toSeconds(to), text: body })
  }
  // automatic captions repeat the previous line under the new one: keep only the new text
  for (let i = 1; i < cues.length; i++) {
    const prev = cues[i - 1].text
    if (cues[i].text.startsWith(prev + '\n')) cues[i].text = cues[i].text.slice(prev.length + 1)
  }
  return cues.filter((c) => c.text.trim())
}

export function parseSubtitles(text, ext) {
  const cues = ext === 'json3' || /^\s*\{/.test(text) ? parseJson3(text) : parseVtt(text)
  return cues.sort((a, b) => a.start - b.start)
}

// the text on screen at `time` (a cue may overlap the next one)
export function cueAt(cues, time) {
  let lo = 0
  let hi = cues.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (cues[mid].start <= time) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  if (found < 0) return ''
  const shown = []
  for (let i = found; i >= 0 && i > found - 3; i--) {
    if (cues[i].end > time) shown.unshift(cues[i].text)
  }
  return shown.join('\n')
}

const languageNames = (() => {
  try {
    return new Intl.DisplayNames(['ru'], { type: 'language' })
  } catch {
    return null
  }
})()

// "Русский (автоперевод)", "English (автоматические)"
export function trackLabel(track) {
  const code = track.lang.replace(/-orig$/, '')
  let name = code
  try {
    name = languageNames?.of(code) || code
  } catch {
    // an odd code stays as it is
  }
  name = name.charAt(0).toUpperCase() + name.slice(1)
  if (!track.auto) return name
  return name + (track.original ? ' (автоматические)' : ' (автоперевод)')
}

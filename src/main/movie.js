import { net } from 'electron'
import { execFile } from 'child_process'

// "What film is this?" — reverse image search on Yandex Images, which knows films and
// series well (it returns a card with the title, year and plot from Kinopoisk). No key:
// it is the same upload the yandex.ru/images page does. Same method as the mobile app.

const MAX_FRAMES = 4

const unescapeHtml = (s) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

function findKey(obj, key, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 12) return undefined
  if (key in obj) return obj[key]
  for (const v of Object.values(obj)) {
    const found = findKey(v, key, depth + 1)
    if (found !== undefined) return found
  }
  return undefined
}

// The film card ("cbirObjectResponses") sits in the page's embedded state, the
// "Кажется, на изображении" guesses in the markup.
function parseYandexResults(html) {
  let card = null
  for (const m of html.matchAll(/data-state="([^"]*cbirObjectResponses[^"]*)"/g)) {
    try {
      const responses = findKey(JSON.parse(unescapeHtml(m[1])), 'objectResponses')
      const first = Array.isArray(responses) ? responses.find((r) => r && r.title) : null
      if (first) {
        card = {
          title: String(first.title),
          subtitle: String(first.subtitle || ''),
          description: String(first.description || '')
        }
        break
      }
    } catch {
      // not this blob
    }
  }
  const tags = []
  const section = html.match(/class="CbirSection CbirTags"[\s\S]*?<\/section>/)?.[0] || ''
  for (const m of section.matchAll(/class="Button-Text">([^<]+)</g)) {
    tags.push(unescapeHtml(m[1]).trim())
  }
  return { card, tags }
}

const YANDEX_HEADERS = {
  'Accept-Language': 'ru'
}

// jpeg: Buffer. Resolves with { card, tags, query }: query is what to search for (title
// and year, or the best guess) and null when nothing was recognised.
async function findFilmByImage(jpeg) {
  const form = new FormData()
  form.append('upfile', new Blob([jpeg], { type: 'image/jpeg' }), 'frame.jpg')
  const request = encodeURIComponent(
    JSON.stringify({ blocks: [{ block: 'b-page_type_search-by-image__link' }] })
  )
  const up = await net.fetch(
    `https://yandex.ru/images/search?rpt=imageview&format=json&request=${request}`,
    { method: 'POST', body: form, signal: AbortSignal.timeout(45000) }
  )
  if (!up.ok) throw new Error('Яндекс ответил ' + up.status)
  const params = (await up.json())?.blocks?.[0]?.params
  if (!params?.cbirId) throw new Error('Яндекс не принял картинку')

  const page = await net.fetch(
    `https://yandex.ru/images/search?cbir_id=${encodeURIComponent(params.cbirId)}&rpt=imageview` +
      `&url=${encodeURIComponent(params.originalImageUrl)}`,
    { headers: YANDEX_HEADERS, signal: AbortSignal.timeout(45000) }
  )
  const html = await page.text()
  if (/showcaptcha|SmartCaptcha/i.test(html)) {
    throw new Error('Яндекс просит ввести капчу. Попробуй чуть позже')
  }

  const parsed = parseYandexResults(html)
  let { card } = parsed
  const tags = parsed.tags
  // Yandex also returns cards for plain objects ("African art", a car model...). Only a
  // card with a release year or a film / series mark is treated as a film.
  const year = card?.subtitle.match(/\b(19|20)\d{2}\b/)?.[0]
  const filmLike = /фильм|сериал|мультфильм|аниме|film|series|movie/i.test(
    `${card?.subtitle} ${card?.description}`
  )
  if (card && !year && !filmLike) {
    if (!tags.includes(card.title)) tags.unshift(card.title)
    card = null
  }
  const query = card ? [card.title, year].filter(Boolean).join(' ') : tags[0] || null
  return { card, tags, query }
}

const dataUrl = (jpeg) => 'data:image/jpeg;base64,' + jpeg.toString('base64')

// Tries up to four pictures of the same video until Yandex names a film; otherwise
// returns the guesses of all of them. frames: [Buffer] (JPEG).
export async function findFilmInFrames(frames) {
  const tags = []
  let lastError = null
  for (const jpeg of frames.slice(0, MAX_FRAMES)) {
    try {
      const r = await findFilmByImage(jpeg)
      if (r.card) return { ...r, preview: dataUrl(jpeg) }
      for (const t of r.tags) if (!tags.includes(t)) tags.push(t)
    } catch (e) {
      lastError = e
    }
  }
  if (!tags.length && lastError) throw lastError
  return { card: null, tags, query: tags[0] || null, preview: frames[0] ? dataUrl(frames[0]) : '' }
}

/* ------------------------------------------------------------------ *
 *  Frames from a link (YouTube, VK, Rutube, TikTok, Instagram...)
 * ------------------------------------------------------------------ */

const run = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(file, args, options, (err, stdout) => (err ? reject(err) : resolve(stdout)))
  })

const BOT_UA = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)'

async function download(url, headers) {
  const res = await net.fetch(url, { headers, signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  return Buffer.from(await res.arrayBuffer())
}

// The preview image a site gives to messengers (og:image): the way Instagram and
// TikTok links work when yt-dlp cannot open them.
async function pagePreview(url) {
  const res = await net.fetch(url, {
    headers: { 'User-Agent': BOT_UA, 'Accept-Language': 'ru,en' },
    signal: AbortSignal.timeout(30000)
  })
  if (!res.ok) throw new Error('Сайт не открылся: ' + res.status)
  const html = await res.text()
  const meta = (prop) => {
    const a = html.match(
      new RegExp(`<meta[^>]+(?:property|name)="${prop}"[^>]+content="([^"]+)"`, 'i')
    )
    const b = html.match(
      new RegExp(`<meta[^>]+content="([^"]+)"[^>]+(?:property|name)="${prop}"`, 'i')
    )
    return (a || b)?.[1]?.replace(/&amp;/g, '&') || null
  }
  const image = meta('og:image') || meta('twitter:image')
  if (!image) throw new Error('На странице нет картинки')
  return download(image)
}

// Real frames at a few points of the video (ffmpeg reads them from the stream, nothing
// is downloaded in full); when that fails, the video's preview picture.
export async function framesFromLink(link, { ytDlpPath, ffmpegPath, userAgent, extraArgs = [] }) {
  let info = null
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
        // a light stream is enough to recognise a film, and is quick to read from
        'bv*[height<=360][height>=240]/worst[height>=240]/worst',
        '-J',
        '--',
        link
      ],
      { maxBuffer: 1024 * 1024 * 64, timeout: 90000 }
    )
    info = JSON.parse(out)
  } catch (e) {
    console.warn('movie: yt-dlp failed:', String(e?.message || e).slice(0, 200))
  }

  // the video's own preview picture is often a poster or a title card: the best candidate
  const thumbnail = thumbnailOf(info)

  const frames = []
  const streamUrl = info?.url || info?.requested_formats?.find((f) => f.vcodec !== 'none')?.url
  const duration = Number(info?.duration) || 0
  if (streamUrl && duration > 4) {
    const headers = Object.entries(info.http_headers || {})
      .map(([k, v]) => `${k}: ${v}\r\n`)
      .join('')
    // not the very start (intro) and not the credits; the frames are read side by side
    const grab = (at) =>
      run(
        ffmpegPath,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          ...(headers ? ['-headers', headers] : []),
          '-ss',
          String(Math.floor(duration * at)),
          '-i',
          streamUrl,
          '-frames:v',
          '1',
          '-vf',
          "scale='min(1280,iw)':-2",
          '-q:v',
          '3',
          '-f',
          'image2pipe',
          '-vcodec',
          'mjpeg',
          'pipe:1'
        ],
        { encoding: 'buffer', maxBuffer: 1024 * 1024 * 20, timeout: 90000 }
      )
    const results = await Promise.allSettled([0.3, 0.55, 0.8].map(grab))
    for (const r of results) {
      // a nearly black frame (a fade, an intro) tells Yandex nothing
      if (r.status === 'fulfilled' && r.value.length > 12000) frames.push(r.value)
      else if (r.status === 'rejected') {
        console.warn('movie: frame failed:', String(r.reason?.message || r.reason).slice(-300))
      }
    }
  }

  const first = await thumbnail
  const all = [...(first ? [first] : []), ...frames]
  if (all.length) return all
  return [await pagePreview(link)]
}

// the best preview picture yt-dlp knows, or null
async function thumbnailOf(info) {
  const urls = [...(info?.thumbnails || []).map((t) => t.url).reverse(), info?.thumbnail].filter(
    (u) => /^https?:/i.test(u || '')
  )
  for (const u of urls.slice(0, 2)) {
    try {
      return await download(u)
    } catch {
      // the next one
    }
  }
  return null
}

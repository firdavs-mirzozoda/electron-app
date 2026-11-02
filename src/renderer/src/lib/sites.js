// A site config tells the app how to search a video site:
//   search.mode 'api'  — fetch a JSON API and map its fields (fast, reliable)
//   search.mode 'url'  — open a search URL in the hidden <webview> and scrape the DOM
//   search.mode 'form' — open the home page, type into its search box, then scrape
// A {token} placeholder in search.apiUrl is filled from site.token.

const YOUTUBE_SITE = {
  id: 'youtube',
  name: 'YouTube',
  homeUrl: 'https://www.youtube.com',
  zoom: 0.25,
  search: {
    mode: 'url',
    urlTemplate: 'https://www.youtube.com/results?search_query={q}',
    inputSelector: 'input#search, input[name="search_query"]',
    submitSelector:
      'button[aria-label="Search"], #search-icon-legacy, button.ytSearchboxComponentSearchButton'
  },
  scrape: {
    cardSelector: 'ytd-video-renderer',
    linkSelector: 'a#thumbnail',
    linkAttr: 'href',
    titleSelector: '#video-title',
    thumbSelector: 'img',
    thumbAttr: 'src',
    durationSelector:
      'badge-shape[role="img"], .badge-shape-wiz__text, span.ytd-thumbnail-overlay-time-status-renderer',
    thumbFromLink: {
      pattern: '(?:v=|/shorts/|/embed/|youtu\\.be/)([a-zA-Z0-9_-]{11})',
      template: 'https://i.ytimg.com/vi/$1/hqdefault.jpg'
    },
    minResults: 9,
    scrollToLoad: true
  }
}

// Rutube exposes a clean JSON search API, so no DOM scraping.
const RUTUBE_SITE = {
  id: 'rutube',
  name: 'Rutube',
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

// VK search needs a login, so it goes through the official API with the user's
// own access_token (vk.com/dev → Standalone app → Implicit Flow, scope=video),
// pasted in this site's settings or set as RENDERER_VITE_VK_TOKEN in .env.
const VK_SITE = {
  id: 'vk',
  name: 'VK Видео',
  homeUrl: 'https://vkvideo.ru',
  zoom: 0.25,
  token: import.meta.env.RENDERER_VITE_VK_TOKEN || '',
  // Prefer VK's plain progressive muxed mp4 ladder (url1080..url360) — a single
  // file that plays directly, no HLS / split-audio. VK caps 1080p at a low
  // bitrate (~0.8 Mbps), so that is as sharp as VK stores it.
  ytdlpFormat: 'url1080/url720/url480/url360/b[height<=1080]/b',
  search: {
    mode: 'api',
    apiUrl: 'https://api.vk.com/method/video.search?q={q}&count=40&v=5.199&access_token={token}',
    resultsPath: 'response.items',
    // VK API has no ready video URL — build the canonical one from the parts.
    map: {
      idTemplate: 'https://vkvideo.ru/video{owner_id}_{id}',
      title: 'title',
      img: 'image.0.url',
      duration: 'duration'
    }
  },
  scrape: {}
}

export const BUILTIN_SITES = [YOUTUBE_SITE, RUTUBE_SITE, VK_SITE]
export const BUILTIN_IDS = BUILTIN_SITES.map((s) => s.id)

export function blankSite() {
  return {
    id: '',
    name: '',
    homeUrl: '',
    zoom: 0.25,
    token: '',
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

export function slugify(s) {
  return (
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '') || 'site-' + Date.now()
  )
}

// Returns an error message, or '' when the config can be saved.
export function validateSite(d) {
  if (!d.name.trim() || !d.homeUrl.trim()) return 'Заполни: Название и URL сайта'
  if (d.search.mode === 'api') {
    const m = d.search.map || {}
    if (
      !d.search.apiUrl.includes('{q}') ||
      (!(m.id || '').trim() && !(m.idTemplate || '').trim())
    ) {
      return 'Для API: нужен URL с {q} и поле «id» или «id-шаблон»'
    }
    return ''
  }
  if (!(d.scrape.cardSelector || '').trim()) return 'Укажи «Селектор карточки»'
  if (d.search.mode === 'url' && !d.search.urlTemplate.includes('{q}')) {
    return 'В «URL поиска» должен быть плейсхолдер {q}'
  }
  return ''
}

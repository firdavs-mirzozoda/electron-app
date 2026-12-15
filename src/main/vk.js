import { net } from 'electron'

// VK Video search without an access_token: the same endpoint vk.com's own web player
// uses (and the mobile app): POST vk.com/al_video.php act=search_video, paged by offset.
// The official API (api.vk.com) needs a personal token that expires; this does not.

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'
const cp1251 = new TextDecoder('windows-1251')

// titles carry HTML entities (letters outside cp1251 arrive as &#1179; etc.)
const decodeEntities = (s) =>
  String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, '')
    .trim()

async function alVideo(params) {
  const res = await net.fetch('https://vk.com/al_video.php', {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Requested-With': 'XMLHttpRequest',
      Referer: 'https://vk.com/al_video.php'
    },
    body: new URLSearchParams({ ...params, al: '1' }).toString(),
    signal: AbortSignal.timeout(20000)
  })
  if (!res.ok) throw new Error('VK ответил ' + res.status)
  return JSON.parse(cp1251.decode(await res.arrayBuffer()).replace(/^<!--/, ''))
}

// [{ id: video page URL, title, img, durations }] for one page of results
export async function vkSearch(query, offset = 0) {
  const j = await alVideo({
    act: 'search_video',
    q: String(query || ''),
    ...(offset ? { offset } : {})
  })
  const list = (j.payload?.[1] || []).find((x) => x && Array.isArray(x.list))?.list || []
  return list
    .filter((it) => Array.isArray(it) && it[0] != null && it[1] != null)
    .map((it) => ({
      id: `https://vkvideo.ru/video${it[0]}_${it[1]}`,
      title: decodeEntities(it[3]),
      img: String(it[2] || ''),
      durations: String(it[5] || '-:--')
    }))
}

import { reactive } from 'vue'

export const QUALITIES = ['1080', '720', '480', '360', '144']

// One download at a time is shown; yt-dlp reports progress per stream, so the
// percentage restarts when it moves from the video track to the audio track.
export function useDownloads() {
  const pending = reactive({ active: false, title: '', percent: 0 })

  window.api.onDownloadProgress((percent) => {
    pending.percent = percent
  })

  async function download(item, quality) {
    if (!item?.id) return
    pending.title = item.title
    pending.percent = 0
    pending.active = true
    try {
      // item.id is the video page URL on any supported site; yt-dlp picks the extractor.
      await window.api.download(item.id, quality)
    } catch (err) {
      console.error('download failed:', err)
      alert('Не удалось скачать: ' + (err?.message || err))
    } finally {
      pending.active = false
    }
  }

  return { pending, download }
}

import { ref } from 'vue'

// AudD wants 2-12s of audio; don't let an early stop cut below that.
const MIN_MS = 3000
// ~7s is what AudD recommends for a reliable match; a second click ends it sooner.
const MAX_MS = 7000

// "What's this song": record a clip from the mic and ask AudD (via the main
// process). onTrack({ artist, title, ... }) is called with a recognized track.
export function useShazam(onTrack) {
  const state = ref('idle') // 'idle' | 'listening' | 'recognizing'
  const toast = ref('')
  let recorder = null
  let startedAt = 0
  let stopTimer = 0
  let toastTimer = 0

  function showToast(msg, ms = 4000) {
    toast.value = msg
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => {
      toast.value = ''
    }, ms)
  }

  function toggle() {
    if (state.value === 'listening') {
      if (recorder && recorder.state === 'recording' && Date.now() - startedAt >= MIN_MS) {
        recorder.stop()
      }
      return
    }
    if (state.value === 'idle') start()
  }

  async function recognize(chunks, mimeType) {
    state.value = 'recognizing'
    try {
      const buf = await new Blob(chunks, { type: mimeType }).arrayBuffer()
      const result = await window.api.shazam(buf, mimeType)
      if (result && result.title) {
        showToast('🎵 ' + [result.artist, result.title].filter(Boolean).join(' - '))
        await onTrack(result)
      } else {
        showToast('Не удалось распознать трек 🤷')
      }
    } catch (err) {
      console.error('shazam failed:', err)
      const msg = String(err?.message || err)
      if (msg.includes('[300]')) {
        showToast('Не расслышал 🤷 — поднеси микрофон ближе к колонке и попробуй ещё раз.', 5000)
      } else {
        showToast('Ошибка распознавания: ' + msg, 6000)
      }
    } finally {
      state.value = 'idle'
    }
  }

  async function start() {
    state.value = 'listening'

    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      })
    } catch (e) {
      state.value = 'idle'
      alert('Нет доступа к микрофону: ' + (e?.message || e))
      return
    }
    const stopStream = () => {
      for (const t of stream.getTracks()) t.stop()
    }

    const mimeType =
      ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].find(
        (t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)
      ) || ''

    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
    } catch (e) {
      stopStream()
      state.value = 'idle'
      alert('Запись звука не поддерживается: ' + (e?.message || e))
      return
    }

    const rec = recorder
    const chunks = []
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size) chunks.push(e.data)
    }
    rec.onstop = () => {
      stopStream()
      recorder = null
      clearTimeout(stopTimer)
      if (chunks.length) recognize(chunks, rec.mimeType || 'audio/webm')
      else state.value = 'idle'
    }

    startedAt = Date.now()
    rec.start()
    stopTimer = setTimeout(() => {
      if (rec.state === 'recording') rec.stop()
    }, MAX_MS)
  }

  return { state, toast, toggle }
}

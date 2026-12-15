import { ref } from 'vue'
import { shazamSignature } from '../lib/shazamSignature'

// Shazam needs a few seconds of audio; don't let an early stop cut below that.
const MIN_MS = 3000
// ~8s gives a reliable match; a second click ends it sooner.
const MAX_MS = 8000
const SAMPLE_RATE = 16000

// The recording (webm/opus) -> 16 kHz mono 16-bit samples, what the fingerprint wants.
async function decodeTo16k(blob) {
  const ctx = new AudioContext()
  let decoded
  try {
    decoded = await ctx.decodeAudioData(await blob.arrayBuffer())
  } finally {
    ctx.close()
  }
  const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * SAMPLE_RATE), SAMPLE_RATE)
  const source = offline.createBufferSource()
  source.buffer = decoded
  source.connect(offline.destination)
  source.start()
  const float = (await offline.startRendering()).getChannelData(0)
  const out = new Int16Array(float.length)
  for (let i = 0; i < float.length; i++) {
    out[i] = Math.max(-32768, Math.min(32767, Math.round(float[i] * 32768)))
  }
  return out
}

// Audio-only stream of everything the computer plays (main process hands out
// the loopback source), or null when that isn't available.
async function captureSystemAudio() {
  let stream
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true })
  } catch {
    return null
  }
  for (const v of stream.getVideoTracks()) {
    v.stop()
    stream.removeTrack(v)
  }
  if (stream.getAudioTracks().length) return stream
  return null
}

// "What's this song": record a clip of what's playing (or the mic), fingerprint
// it here and ask Shazam (via the main process, no key needed).
// onTrack({ artist, title, ... }) is called with a recognized track.
export function useShazam(onTrack) {
  const state = ref('idle') // 'idle' | 'listening' | 'recognizing'
  const toast = ref('')
  let recorder = null
  let fromSystem = false // the clip came from system audio, not the microphone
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
      const samples = await decodeTo16k(new Blob(chunks, { type: mimeType }))
      const sig = shazamSignature(samples)
      // too quiet to fingerprint: same as "no match"
      const silent = sig.peaks < 10
      const result = silent
        ? null
        : await window.api.shazam({ uri: sig.uri, samplems: sig.samplems })
      if (result && result.title) {
        showToast('🎵 ' + [result.artist, result.title].filter(Boolean).join(' - '))
        await onTrack(result)
      } else if (silent && fromSystem) {
        showToast('Ничего не играет — включи музыку и нажми ещё раз.', 5000)
      } else {
        showToast('Не удалось распознать трек 🤷')
      }
    } catch (err) {
      console.error('shazam failed:', err)
      // Electron puts "Error invoking remote method ..." in front of the real message
      const msg = String(err?.message || err).replace(
        /^Error invoking remote method '[^']+':\s*(Error:\s*)?/,
        ''
      )
      showToast(/^Shazam/.test(msg) ? msg : 'Ошибка распознавания: ' + msg, 9000)
    } finally {
      state.value = 'idle'
    }
  }

  async function start() {
    state.value = 'listening'

    // First choice: the sound the computer itself plays, so headphones don't matter.
    // Fallback: the microphone (no loopback on this system).
    let stream = await captureSystemAudio()
    fromSystem = !!stream
    if (!stream) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        })
      } catch (e) {
        state.value = 'idle'
        alert('Нет доступа к микрофону: ' + (e?.message || e))
        return
      }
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

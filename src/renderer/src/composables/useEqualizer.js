import { onBeforeUnmount, ref } from 'vue'
import { loadString, save } from '../lib/storage'

// One AudioContext for the whole app: the player is re-created for every video,
// and each new media element is routed through the same analyser.
let audioCtx = null
let analyser = null
let freqData = null
let sourceNode = null
let routedEl = null

function routeAudio(el) {
  if (!el) return
  const Ctx = window.AudioContext || window.webkitAudioContext
  if (!Ctx) return
  try {
    if (!audioCtx) {
      audioCtx = new Ctx()
      analyser = audioCtx.createAnalyser()
      analyser.fftSize = 512
      analyser.smoothingTimeConstant = 0.82
      analyser.connect(audioCtx.destination)
      freqData = new Uint8Array(analyser.frequencyBinCount)
    }
    if (routedEl !== el) {
      sourceNode?.disconnect()
      sourceNode = audioCtx.createMediaElementSource(el)
      sourceNode.connect(analyser)
      routedEl = el
    }
    resumeAudio()
  } catch (e) {
    console.warn('audio routing failed:', e && e.message)
  }
}

function resumeAudio() {
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {})
}

// Spectrum bars drawn on a canvas. With no live audio data it falls back to a
// gentle fake wave while playing.
export function useEqualizer(canvasRef, isPlaying) {
  const enabled = ref(loadString('eq-off') !== '1')
  let raf = 0
  let peaks = null
  let accent = ''
  let frame = 0

  function draw() {
    const c = canvasRef.value
    if (!c) return
    const ctx = c.getContext('2d')
    const dpr = window.devicePixelRatio || 1
    const w = c.clientWidth
    const h = c.clientHeight
    if (!w || !h) return
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr)
      c.height = Math.round(h * dpr)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    if (!enabled.value) return

    // the bars follow the theme's accent colour (re-read now and then, not every frame)
    if (!accent || frame++ % 90 === 0) {
      accent =
        getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim() ||
        '91,141,239'
    }

    const BARS = Math.max(28, Math.min(72, Math.floor(w / 12)))
    if (!peaks || peaks.length !== BARS) peaks = new Float32Array(BARS)

    let live = false
    if (analyser) {
      analyser.getByteFrequencyData(freqData)
      for (let i = 4; i < freqData.length; i += 8) {
        if (freqData[i]) {
          live = true
          break
        }
      }
    }
    const t = performance.now() / 1000
    const gap = w / BARS
    for (let i = 0; i < BARS; i++) {
      let v
      if (live) {
        const idx = Math.floor(Math.pow(i / BARS, 1.45) * (freqData.length * 0.68)) + 1
        v = Math.pow((freqData[idx] || 0) / 255, 0.9)
      } else if (isPlaying.value) {
        const a = Math.sin(t * 2.4 + i * 0.55)
        const b = Math.sin(t * 6.1 + i * 0.9)
        v = 0.1 + 0.34 * (a * a) + 0.18 * (b * b)
      } else {
        v = 0.025
      }

      peaks[i] = v > peaks[i] ? v : peaks[i] * 0.92 + v * 0.08
      const bh = Math.max(2, peaks[i] * h)
      const grad = ctx.createLinearGradient(0, h, 0, h - bh)
      grad.addColorStop(0, `rgba(${accent},0.1)`)
      grad.addColorStop(0.55, `rgba(${accent},0.55)`)
      grad.addColorStop(1, `rgba(${accent},0.95)`)
      ctx.fillStyle = grad
      const bw = gap * 0.62
      ctx.fillRect(i * gap + (gap - bw) / 2, h - bh, bw, bh)
    }
  }

  function start() {
    if (raf) return
    const loop = () => {
      raf = requestAnimationFrame(loop)
      draw()
    }
    loop()
  }

  function stop() {
    cancelAnimationFrame(raf)
    raf = 0
  }

  function toggle() {
    enabled.value = !enabled.value
    save('eq-off', enabled.value ? '0' : '1')
    if (enabled.value) start()
  }

  onBeforeUnmount(() => {
    stop()
    if (audioCtx && audioCtx.state === 'running') audioCtx.suspend().catch(() => {})
  })

  return { enabled, toggle, start, route: routeAudio, resume: resumeAudio }
}

import { onBeforeUnmount, reactive } from 'vue'
import { loadJSON, loadString, save } from '../lib/storage'

/* ------------------------------------------------------------------ *
 *  A real 10-band equalizer plus the visualizer drawn over the video.
 *
 *  One AudioContext for the whole app: the player is re-created for every
 *  video, and each new media element is routed through the same chain:
 *    source → preamp → 10 bands → bass shelf → stereo width
 *           → [loudness compressor] → analyser → out
 * ------------------------------------------------------------------ */

export const BANDS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
export const MAX_DB = 12
export const BASS_MAX = 12 // dB of the "Бас" knob
export const WIDTH_MAX = 100 // % of the "3D" knob

const flat = () => BANDS.map(() => 0)

export const PRESETS = [
  { id: 'flat', label: 'Ровно', gains: flat() },
  { id: 'bass', label: 'Бас', gains: [7, 6, 5, 3, 1, 0, 0, 0, 0, 0] },
  { id: 'superbass', label: 'Супер-бас', gains: [11, 10, 8, 5, 1, 0, -1, -1, 0, 0] },
  { id: 'vocal', label: 'Голос', gains: [-3, -2, -1, 1, 4, 5, 4, 2, 0, -1] },
  { id: 'cinema', label: 'Кино', gains: [4, 3, 1, 0, 2, 3, 3, 2, 1, 0] },
  { id: 'rock', label: 'Рок', gains: [5, 4, 2, -1, -2, -1, 2, 4, 5, 5] },
  { id: 'pop', label: 'Поп', gains: [-1, 1, 3, 4, 3, 0, -1, -1, 0, 1] },
  { id: 'electro', label: 'Электро', gains: [6, 5, 1, 0, -2, 1, 0, 2, 5, 6] },
  { id: 'classic', label: 'Классика', gains: [4, 3, 2, 1, -1, -1, 0, 2, 3, 4] },
  { id: 'treble', label: 'Высокие', gains: [0, 0, 0, 0, 0, 1, 3, 5, 7, 8] }
]

export const STYLES = [
  { id: 'bars', label: 'Полосы' },
  { id: 'neon', label: 'Неон' },
  { id: 'wave', label: 'Волна' },
  { id: 'off', label: 'Выкл' }
]

const saved = loadJSON('eq-settings', null)
export const eq = reactive({
  on: saved?.on ?? true, // the sound is changed
  gains: Array.isArray(saved?.gains) && saved.gains.length === BANDS.length ? saved.gains : flat(),
  preset: saved?.preset ?? 'flat', // '' once a band is moved by hand
  bass: saved?.bass ?? 0, // extra low shelf, dB
  width: saved?.width ?? 0, // stereo widening, %
  loud: saved?.loud ?? false, // even loudness (quiet speech up, loud bangs down)
  style: saved?.style ?? (loadString('eq-off') === '1' ? 'off' : 'bars')
})

function persist() {
  save('eq-settings', { ...eq, gains: [...eq.gains] })
}

let audioCtx = null
let analyser = null
let freqData = null
let preamp = null
let filters = []
let bassShelf = null
let widen = null // { input, output, direct: [gLL, gRR], cross: [gLR, gRL] }
let comp = null
let makeup = null
let sourceNode = null
let routedEl = null

// L' = L·(1+w)/2 + R·(1−w)/2 — w = 1 is the original, 2 is twice as wide
function buildWidener(ctx) {
  const input = ctx.createGain()
  // a mono source is spread to both channels first, or the splitter would leave the right empty
  input.channelCount = 2
  input.channelCountMode = 'explicit'
  input.channelInterpretation = 'speakers'
  const split = ctx.createChannelSplitter(2)
  const merge = ctx.createChannelMerger(2)
  const g = () => ctx.createGain()
  const gLL = g()
  const gRR = g()
  const gLR = g()
  const gRL = g()
  input.connect(split)
  split.connect(gLL, 0)
  split.connect(gLR, 0)
  split.connect(gRR, 1)
  split.connect(gRL, 1)
  gLL.connect(merge, 0, 0)
  gRL.connect(merge, 0, 0)
  gRR.connect(merge, 0, 1)
  gLR.connect(merge, 0, 1)
  return { input, output: merge, direct: [gLL, gRR], cross: [gLR, gRL] }
}

function buildChain(ctx) {
  preamp = ctx.createGain()
  filters = BANDS.map((f, i) => {
    const b = ctx.createBiquadFilter()
    b.type = i === 0 ? 'lowshelf' : i === BANDS.length - 1 ? 'highshelf' : 'peaking'
    b.frequency.value = f
    b.Q.value = 1.1
    return b
  })
  bassShelf = ctx.createBiquadFilter()
  bassShelf.type = 'lowshelf'
  bassShelf.frequency.value = 95
  widen = buildWidener(ctx)
  comp = ctx.createDynamicsCompressor()
  comp.threshold.value = -26
  comp.knee.value = 12
  comp.ratio.value = 4
  comp.attack.value = 0.006
  comp.release.value = 0.25
  makeup = ctx.createGain()
  makeup.gain.value = 1.6
  analyser = ctx.createAnalyser()
  analyser.fftSize = 2048
  analyser.smoothingTimeConstant = 0.8
  freqData = new Uint8Array(analyser.frequencyBinCount)

  preamp.connect(filters[0])
  for (let i = 0; i < filters.length - 1; i++) filters[i].connect(filters[i + 1])
  filters[filters.length - 1].connect(bassShelf)
  bassShelf.connect(widen.input)
  comp.connect(makeup)
  analyser.connect(ctx.destination)
  wireLoudness()
  applyAll()
}

function wireLoudness() {
  if (!widen) return
  widen.output.disconnect()
  makeup.disconnect()
  if (eq.loud) {
    widen.output.connect(comp)
    makeup.connect(analyser)
  } else {
    widen.output.connect(analyser)
  }
}

// filters at 0 dB pass the sound untouched, so "off" is everything at 0
function applyAll() {
  if (!filters.length) return
  const now = audioCtx.currentTime
  const gains = eq.on ? eq.gains : flat()
  gains.forEach((g, i) => filters[i].gain.setTargetAtTime(g, now, 0.03))
  const bass = eq.on ? eq.bass : 0
  bassShelf.gain.setTargetAtTime(bass, now, 0.03)
  const w = 1 + (eq.on ? eq.width : 0) / 100
  widen.direct.forEach((n) => n.gain.setTargetAtTime((1 + w) / 2, now, 0.03))
  widen.cross.forEach((n) => n.gain.setTargetAtTime((1 - w) / 2, now, 0.03))
  // boosts would clip: the whole signal is lowered by part of the biggest boost
  const top = Math.max(0, ...gains.map((g, i) => g + (i < 3 ? bass * 0.8 : 0)))
  preamp.gain.setTargetAtTime(Math.pow(10, (-top * 0.55) / 20), now, 0.03)
}

const changed = () => {
  applyAll()
  persist()
}

export function setBand(i, db) {
  eq.gains[i] = Math.round(Math.max(-MAX_DB, Math.min(MAX_DB, db)) * 2) / 2
  eq.preset = ''
  eq.on = true
  changed()
}

export function applyPreset(id) {
  const p = PRESETS.find((x) => x.id === id)
  if (!p) return
  eq.gains = [...p.gains]
  eq.preset = id
  eq.on = true
  changed()
}

export function setBass(db) {
  eq.bass = Math.round(Math.max(0, Math.min(BASS_MAX, db)) * 2) / 2
  eq.on = true
  changed()
}

export function setWidth(p) {
  eq.width = Math.round(Math.max(0, Math.min(WIDTH_MAX, p)))
  eq.on = true
  changed()
}

export function setEqOn(v) {
  eq.on = v
  changed()
}

export function setLoud(v) {
  eq.loud = v
  wireLoudness()
  persist()
}

export function setStyle(id) {
  eq.style = id
  persist()
}

export function resetEq() {
  Object.assign(eq, { on: true, gains: flat(), preset: 'flat', bass: 0, width: 0, loud: false })
  wireLoudness()
  changed()
}

// dB of the whole chain at each frequency (for the curve in the panel)
export function responseAt(freqs) {
  const out = new Float32Array(freqs.length)
  if (!filters.length) {
    // no audio yet: a close enough estimate from the band gains
    freqs.forEach((f, k) => {
      let db = 0
      BANDS.forEach((b, i) => {
        const d = Math.log2(f / b)
        db += (eq.on ? eq.gains[i] : 0) * Math.exp(-d * d * 1.4)
      })
      if (eq.on) db += eq.bass / (1 + Math.pow(f / 95, 2))
      out[k] = db
    })
    return out
  }
  const mag = new Float32Array(freqs.length)
  const ph = new Float32Array(freqs.length)
  for (const b of [...filters, bassShelf]) {
    b.getFrequencyResponse(freqs, mag, ph)
    for (let k = 0; k < freqs.length; k++) out[k] += 20 * Math.log10(mag[k] || 1e-6)
  }
  return out
}

// the live spectrum, 0..1 at a frequency (for the panel's background)
export function levelAt(freq) {
  if (!analyser || !freqData) return 0
  const idx = Math.round((freq / (audioCtx.sampleRate / 2)) * freqData.length)
  return (freqData[Math.min(freqData.length - 1, Math.max(0, idx))] || 0) / 255
}

// how hard the bass hits right now, 0..1 (the panel pulses with it)
export function bassLevel() {
  if (!freqData) return 0
  let m = 0
  for (let i = 1; i < 8; i++) m = Math.max(m, freqData[i])
  return m / 255
}

function routeAudio(el) {
  if (!el) return
  const Ctx = window.AudioContext || window.webkitAudioContext
  if (!Ctx) return
  try {
    if (!audioCtx) {
      audioCtx = new Ctx()
      buildChain(audioCtx)
    }
    if (routedEl !== el) {
      sourceNode?.disconnect()
      sourceNode = audioCtx.createMediaElementSource(el)
      sourceNode.connect(preamp)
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

/* ------------------------------------------------------------------ *
 *  The visualizer
 * ------------------------------------------------------------------ */

export function accentHsl() {
  const rgb = (
    getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb') || '91,141,239'
  )
    .split(',')
    .map((x) => Number(x) / 255)
  const [r, g, b] = rgb
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [220, 70, l * 100]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0)
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  return [h * 60, s * 100, l * 100]
}

const MAX_SPARKS = 160

// Spectrum drawn on a canvas over the video. With no live audio data it falls
// back to a gentle fake wave while playing. `progress()` → [0..1 or < 0 for none, the bar's
// inset from the canvas edges in px]: the canvas stands on the progress bar and lights the
// playhead. The bar is painted in the same colours (CSS variables --eq-c0..2 on the player).
export function useEqualizer(canvasRef, isPlaying, progress = () => [-1, 0]) {
  let raf = 0
  let bars = null // smoothed heights
  let prev = null // last frame's raw values (a jump = a hit)
  let caps = null // falling peak caps
  let capV = null
  let back = null // the slow layer of the wave
  let hsl = null
  let frame = 0
  let pulse = 0 // smoothed bass, for the glow
  const sparks = []

  // log-spaced band edges: bass gets as many bars as treble, like a real analyser
  function sample(i, n) {
    const nyq = audioCtx ? audioCtx.sampleRate / 2 : 24000
    const f0 = 30 * Math.pow(16000 / 30, i / n)
    const f1 = 30 * Math.pow(16000 / 30, (i + 1) / n)
    const a = Math.floor((f0 / nyq) * freqData.length)
    const b = Math.max(a + 1, Math.ceil((f1 / nyq) * freqData.length))
    let m = 0
    for (let k = a; k < b && k < freqData.length; k++) m = Math.max(m, freqData[k])
    // treble is naturally quieter: lift it a little so the right side moves too
    return Math.pow(m / 255, 1.35) * (1 + (i / n) * 0.4)
  }

  function spark(x, y, hue) {
    if (sparks.length >= MAX_SPARKS) sparks.shift()
    sparks.push({
      x,
      y,
      vx: (Math.random() - 0.5) * 50,
      vy: -(70 + Math.random() * 130),
      life: 1,
      hue,
      r: 1 + Math.random() * 1.8
    })
  }

  function draw(dt) {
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

    // the colours follow the theme's accent (re-read now and then, not every frame)
    if (!hsl || frame++ % 90 === 0) hsl = accentHsl()
    const t = performance.now() / 1000
    const H = hsl[0] + Math.sin(t * 0.25) * 18 // the colours slowly breathe
    const S = Math.max(70, hsl[1])
    const col = (shift, l, a) => `hsla(${H + shift},${S}%,${l}%,${a})`
    // the progress bar wears the same colours
    if (frame % 6 === 0 && c.parentElement) {
      const ps = c.parentElement.style
      ps.setProperty('--eq-c0', col(-30, 62, 1))
      ps.setProperty('--eq-c1', col(15, 64, 1))
      ps.setProperty('--eq-c2', col(65, 68, 1))
    }
    if (eq.style === 'off') return

    const style = eq.style
    const N =
      style === 'wave'
        ? 110
        : style === 'neon'
          ? Math.max(24, Math.min(64, Math.floor(w / 26))) // per half
          : Math.max(32, Math.min(90, Math.floor(w / 13)))
    if (!bars || bars.length !== N) {
      bars = new Float32Array(N)
      prev = new Float32Array(N)
      caps = new Float32Array(N)
      capV = new Float32Array(N)
      back = new Float32Array(N)
    }

    let live = false
    if (analyser) {
      analyser.getByteFrequencyData(freqData)
      for (let i = 2; i < 300; i += 6) {
        if (freqData[i]) {
          live = true
          break
        }
      }
    }
    const k = Math.min(3, dt * 60) // frame-rate independent smoothing
    const pending = [] // bars that were just hit: they throw sparks
    for (let i = 0; i < N; i++) {
      let v
      if (live) v = Math.min(1, sample(i, N))
      else if (isPlaying.value) {
        const a = Math.sin(t * 2.4 + i * 0.35)
        const b = Math.sin(t * 5.3 + i * 0.7)
        v = 0.08 + 0.26 * (a * a) + 0.14 * (b * b)
      } else v = 0.02
      const hit = v - prev[i]
      prev[i] = v
      bars[i] =
        v > bars[i]
          ? bars[i] + (v - bars[i]) * Math.min(1, 0.65 * k)
          : bars[i] + (v - bars[i]) * 0.14 * k
      back[i] += (v - back[i]) * 0.06 * k
      if (bars[i] >= caps[i]) {
        caps[i] = bars[i]
        capV[i] = 0
      } else {
        capV[i] += 0.0016 * k
        caps[i] = Math.max(bars[i], caps[i] - capV[i] * k)
      }
      if (live && hit > 0.16 && v > 0.45 && Math.random() < 0.7) pending.push(i)
    }

    let bass = 0
    const nb = Math.max(2, Math.round(N / 10))
    for (let i = 0; i < nb; i++) bass += bars[i]
    bass /= nb
    pulse += (bass - pulse) * Math.min(1, 0.25 * k)
    const glow = 10 + pulse * 28
    const MAXH = h * 0.62 // bars leave room above for the sparks

    // a soft light at the foot of the video that breathes with the bass
    ctx.globalCompositeOperation = 'lighter'
    // an ellipse that fades out before the top edge, so the glow has no visible border
    const sx = (w * 0.6) / (h * 0.9)
    ctx.save()
    ctx.translate(w / 2, h)
    ctx.scale(sx, 1)
    const amb = ctx.createRadialGradient(0, 0, 0, 0, 0, h * 0.9)
    amb.addColorStop(0, col(0, 55, 0.16 + pulse * 0.34))
    amb.addColorStop(0.6, col(30, 50, 0.05 + pulse * 0.08))
    amb.addColorStop(1, col(40, 50, 0))
    ctx.fillStyle = amb
    ctx.fillRect(-w / (2 * sx), -h, w / sx, h)
    ctx.restore()
    ctx.globalCompositeOperation = 'source-over'

    const across = ctx.createLinearGradient(0, 0, w, 0)
    if (style === 'neon') {
      across.addColorStop(0, col(60, 66, 1))
      across.addColorStop(0.5, col(-20, 62, 1))
      across.addColorStop(1, col(60, 66, 1))
    } else {
      across.addColorStop(0, col(-30, 62, 1))
      across.addColorStop(0.5, col(15, 64, 1))
      across.addColorStop(1, col(65, 68, 1))
    }

    if (style === 'wave') {
      const pts = (arr, scale) =>
        Array.from(arr, (v, i) => [(i / (N - 1)) * w, h - Math.max(1.5, v * MAXH * scale)])
      const curve = (p) => {
        ctx.moveTo(p[0][0], p[0][1])
        for (let i = 1; i < p.length - 1; i++) {
          ctx.quadraticCurveTo(
            p[i][0],
            p[i][1],
            (p[i][0] + p[i + 1][0]) / 2,
            (p[i][1] + p[i + 1][1]) / 2
          )
        }
        ctx.lineTo(p[p.length - 1][0], p[p.length - 1][1])
      }
      const fillUnder = (p, alpha) => {
        ctx.beginPath()
        curve(p)
        ctx.lineTo(w, h)
        ctx.lineTo(0, h)
        ctx.closePath()
        const down = ctx.createLinearGradient(0, h - MAXH, 0, h)
        down.addColorStop(0, `rgba(255,255,255,${alpha})`)
        down.addColorStop(1, 'rgba(255,255,255,0)')
        ctx.save()
        ctx.clip()
        ctx.fillStyle = across
        ctx.globalAlpha = alpha
        ctx.fillRect(0, 0, w, h)
        ctx.globalCompositeOperation = 'destination-in'
        ctx.globalAlpha = 1
        ctx.fillStyle = down
        ctx.fillRect(0, 0, w, h)
        ctx.restore()
      }
      const pb = pts(back, 1.15)
      const pf = pts(bars, 1)
      fillUnder(pb, 0.35)
      fillUnder(pf, 0.75)
      ctx.lineWidth = 2.4
      ctx.strokeStyle = across
      ctx.shadowColor = col(10, 60, 0.95)
      ctx.shadowBlur = glow
      ctx.beginPath()
      curve(pf)
      ctx.stroke()
      ctx.lineWidth = 1.2
      ctx.globalAlpha = 0.55
      ctx.beginPath()
      curve(pb)
      ctx.stroke()
      ctx.globalAlpha = 1
      ctx.shadowBlur = 0
      for (const i of pending) spark(pf[i][0], pf[i][1], H + (i / N) * 90 - 30)
    } else if (style === 'neon') {
      // mirrored from the centre: bass in the middle, treble to the edges, thin glowing lines
      const half = w / 2
      const gap = half / N
      ctx.beginPath()
      for (let i = 0; i < N; i++) {
        const bh = Math.max(2, bars[i] * MAXH)
        for (const s of [-1, 1]) {
          const x = half + s * (i + 0.5) * gap
          ctx.moveTo(x, h - 2)
          ctx.lineTo(x, h - bh)
        }
      }
      ctx.lineCap = 'round'
      ctx.lineWidth = Math.max(2, gap * 0.34)
      ctx.strokeStyle = across
      ctx.shadowColor = col(-10, 62, 1)
      ctx.shadowBlur = glow
      ctx.stroke()
      // a white-hot core in the loud ones
      ctx.lineWidth = Math.max(1, gap * 0.12)
      ctx.strokeStyle = 'rgba(255,255,255,0.75)'
      ctx.shadowBlur = 0
      ctx.beginPath()
      for (let i = 0; i < N; i++) {
        if (bars[i] < 0.35) continue
        const bh = bars[i] * MAXH
        for (const s of [-1, 1]) {
          const x = half + s * (i + 0.5) * gap
          ctx.moveTo(x, h - 4)
          ctx.lineTo(x, h - bh + 3)
        }
      }
      ctx.stroke()
      // floating dots for the peaks
      ctx.fillStyle = '#fff'
      ctx.shadowColor = col(40, 75, 1)
      ctx.shadowBlur = 10
      ctx.beginPath()
      for (let i = 0; i < N; i++) {
        if (caps[i] < 0.06) continue
        const y = h - caps[i] * MAXH - 8
        for (const s of [-1, 1]) {
          const x = half + s * (i + 0.5) * gap
          ctx.moveTo(x + 1.8, y)
          ctx.arc(x, y, 1.8, 0, Math.PI * 2)
        }
      }
      ctx.fill()
      ctx.shadowBlur = 0
      ctx.lineCap = 'butt'
      for (const i of pending) {
        const y = h - bars[i] * MAXH
        spark(half + (i + 0.5) * gap, y, H - 20 + (i / N) * 80)
        spark(half - (i + 0.5) * gap, y, H - 20 + (i / N) * 80)
      }
    } else {
      // bars: rounded, glowing, with caps that hang a moment and fall
      const gap = w / N
      const bw = Math.max(2, gap * 0.58)
      const r = Math.min(bw / 2, 4)
      ctx.beginPath()
      for (let i = 0; i < N; i++) {
        const bh = Math.max(3, bars[i] * MAXH)
        ctx.roundRect(i * gap + (gap - bw) / 2, h - bh, bw, bh, [r, r, 1, 1])
      }
      // glow first, under the bars
      ctx.shadowColor = col(10, 60, 0.9)
      ctx.shadowBlur = glow
      ctx.fillStyle = col(10, 50, 0.35)
      ctx.fill()
      ctx.shadowBlur = 0
      ctx.save()
      ctx.clip()
      ctx.fillStyle = across
      ctx.fillRect(0, 0, w, h)
      const up = ctx.createLinearGradient(0, h, 0, h - MAXH)
      up.addColorStop(0, 'rgba(0,0,0,0.55)')
      up.addColorStop(0.55, 'rgba(0,0,0,0)')
      up.addColorStop(1, 'rgba(255,255,255,0.35)')
      ctx.fillStyle = up
      ctx.fillRect(0, 0, w, h)
      ctx.restore()

      ctx.fillStyle = 'rgba(255,255,255,0.95)'
      ctx.shadowColor = col(30, 75, 1)
      ctx.shadowBlur = 8
      for (let i = 0; i < N; i++) {
        if (caps[i] < 0.04) continue
        const y = h - Math.max(3, caps[i] * MAXH) - 5
        ctx.fillRect(i * gap + (gap - bw) / 2, y, bw, 2)
      }
      ctx.shadowBlur = 0
      for (const i of pending) spark(i * gap + gap / 2, h - bars[i] * MAXH, H - 30 + (i / N) * 95)
    }

    // a light at the playhead that rises with the music (the bar is inset from the edges)
    const [played, inset] = progress()
    if (played >= 0) {
      const x = inset + Math.max(0, Math.min(1, played)) * (w - inset * 2)
      ctx.globalCompositeOperation = 'lighter'
      // never taller than the canvas, or its round edge would be cut flat at the top
      const rad = Math.min(h * 0.9, (22 + pulse * 70) * 1.6)
      const g = ctx.createRadialGradient(x, h, 0, x, h, rad)
      g.addColorStop(0, col(20, 75, 0.55 + pulse * 0.3))
      g.addColorStop(1, col(20, 60, 0))
      ctx.fillStyle = g
      ctx.fillRect(x - rad, h - rad, rad * 2, rad)
      ctx.globalCompositeOperation = 'source-over'
    }

    // sparks: fly up from the hits, slow down and fade
    if (sparks.length) {
      ctx.globalCompositeOperation = 'lighter'
      for (let i = sparks.length - 1; i >= 0; i--) {
        const p = sparks[i]
        p.life -= dt * 0.9
        if (p.life <= 0 || p.y < -10) {
          sparks.splice(i, 1)
          continue
        }
        p.x += p.vx * dt
        p.y += p.vy * dt
        p.vy *= 1 - dt * 0.9
        p.vx += Math.sin(t * 3 + p.y * 0.05) * dt * 20
        const a = p.life * p.life
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 5)
        g.addColorStop(0, `hsla(${p.hue},100%,85%,${a})`)
        g.addColorStop(0.35, `hsla(${p.hue},100%,62%,${a * 0.5})`)
        g.addColorStop(1, `hsla(${p.hue},100%,50%,0)`)
        ctx.fillStyle = g
        ctx.fillRect(p.x - p.r * 5, p.y - p.r * 5, p.r * 10, p.r * 10)
      }
      ctx.globalCompositeOperation = 'source-over'
    }
  }

  function start() {
    if (raf) return
    let last = performance.now()
    const loop = (now) => {
      raf = requestAnimationFrame(loop)
      const dt = Math.min(0.1, Math.max(0.001, ((now || performance.now()) - last) / 1000))
      last = now || performance.now()
      draw(dt)
    }
    loop(performance.now())
  }

  function stop() {
    cancelAnimationFrame(raf)
    raf = 0
  }

  onBeforeUnmount(() => {
    stop()
    if (audioCtx && audioCtx.state === 'running') audioCtx.suspend().catch(() => {})
  })

  return { start, route: routeAudio, resume: resumeAudio }
}

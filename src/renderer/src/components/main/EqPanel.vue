<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import EqKnob from './EqKnob.vue'
import {
  BANDS,
  BASS_MAX,
  MAX_DB,
  PRESETS,
  STYLES,
  WIDTH_MAX,
  accentHsl,
  applyPreset,
  bassLevel,
  eq,
  levelAt,
  resetEq,
  responseAt,
  setBand,
  setBass,
  setEqOn,
  setLoud,
  setStyle,
  setWidth
} from '../../composables/useEqualizer'

// The equalizer panel: a live spectrum under the curve of the 10 bands (dragged with the
// mouse or the wheel), presets, the bass and 3D knobs, even loudness and the visualizer's look.

const props = defineProps({
  // the mini player is too small to hold the panel: it then opens next to it, smaller
  dockTo: { type: Object, default: null } // the mini player's element
})
const compact = !!props.dockTo

const panel = ref(null)
const canvas = ref(null)
const W = compact ? 296 : 368
const H = compact ? 118 : 184
const PAD_X = compact ? 12 : 16
const PAD_Y = compact ? 12 : 18

// beside the mini player (to its left), or above it when the window is too narrow
const dock = reactive({})
function place() {
  if (!props.dockTo) return
  const r = props.dockTo.getBoundingClientRect()
  const pw = panel.value?.offsetWidth || 330
  const ph = panel.value?.offsetHeight || 420
  const vw = window.innerWidth
  const vh = window.innerHeight
  let left = r.left - pw - 12
  let top = r.bottom - ph
  if (left < 8) {
    left = r.right - pw
    top = r.top - ph - 12
  }
  dock.left = Math.max(8, Math.min(vw - pw - 8, left)) + 'px'
  dock.top = Math.max(8, Math.min(vh - ph - 8, top)) + 'px'
}
const F_MIN = 20
const F_MAX = 20000
const POINTS = 240

const xOf = (f) => PAD_X + (Math.log(f / F_MIN) / Math.log(F_MAX / F_MIN)) * (W - PAD_X * 2)
const yOf = (db) => H / 2 - (db / MAX_DB) * (H / 2 - PAD_Y)
const dbOf = (y) => ((H / 2 - y) / (H / 2 - PAD_Y)) * MAX_DB

const freqs = new Float32Array(POINTS)
for (let i = 0; i < POINTS; i++) freqs[i] = F_MIN * Math.pow(F_MAX / F_MIN, i / (POINTS - 1))
const spec = new Float32Array(POINTS)

const hover = ref(-1)
const drag = ref(-1)

const label = (f) => (f >= 1000 ? f / 1000 + 'k' : String(f))
const dbText = (v) => (v > 0 ? '+' : '') + (v % 1 ? v.toFixed(1) : String(v))
const presetName = computed(() =>
  !eq.on ? 'Выключен' : PRESETS.find((p) => p.id === eq.preset)?.label || 'Свой'
)

let raf = 0
let hsl = null
let tick = 0
let pulse = 0
function draw() {
  raf = requestAnimationFrame(draw)
  const c = canvas.value
  if (!c) return
  const dpr = window.devicePixelRatio || 1
  if (c.width !== W * dpr) {
    c.width = W * dpr
    c.height = H * dpr
  }
  const ctx = c.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, W, H)
  if (!hsl || tick++ % 60 === 0) hsl = accentHsl()
  const [Hu, S] = hsl
  const col = (shift, l, a) => `hsla(${Hu + shift},${Math.max(70, S)}%,${l}%,${a})`

  // the panel breathes with the bass
  pulse += (bassLevel() - pulse) * 0.2
  panel.value?.style.setProperty('--pulse', pulse.toFixed(3))

  // grid
  ctx.lineWidth = 1
  ctx.font = '600 9px system-ui, sans-serif'
  for (const db of [-12, -6, 0, 6, 12]) {
    const y = Math.round(yOf(db)) + 0.5
    ctx.strokeStyle = db === 0 ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.05)'
    ctx.setLineDash(db === 0 ? [] : [2, 4])
    ctx.beginPath()
    ctx.moveTo(PAD_X, y)
    ctx.lineTo(W - PAD_X, y)
    ctx.stroke()
    if (db) {
      ctx.fillStyle = 'rgba(255,255,255,0.25)'
      ctx.fillText((db > 0 ? '+' : '') + db, W - PAD_X - 14, y - 3)
    }
  }
  ctx.setLineDash([])

  // live spectrum behind the curve
  for (let i = 0; i < POINTS; i++) {
    const v = levelAt(freqs[i])
    spec[i] = v > spec[i] ? v : spec[i] * 0.9 + v * 0.1
  }
  ctx.beginPath()
  ctx.moveTo(xOf(freqs[0]), H)
  for (let i = 0; i < POINTS; i++) ctx.lineTo(xOf(freqs[i]), H - spec[i] * (H - 8))
  ctx.lineTo(xOf(freqs[POINTS - 1]), H)
  ctx.closePath()
  const sg = ctx.createLinearGradient(0, 0, 0, H)
  sg.addColorStop(0, col(30, 65, 0.4))
  sg.addColorStop(1, col(0, 50, 0.02))
  ctx.fillStyle = sg
  ctx.fill()

  // the curve: what the sound goes through
  const resp = responseAt(freqs)
  const pts = Array.from(resp, (db, i) => [
    xOf(freqs[i]),
    yOf(Math.max(-MAX_DB - 3, Math.min(MAX_DB + 3, db)))
  ])
  const across = ctx.createLinearGradient(PAD_X, 0, W - PAD_X, 0)
  across.addColorStop(0, col(-30, 62, 1))
  across.addColorStop(0.5, col(15, 64, 1))
  across.addColorStop(1, col(65, 68, 1))

  ctx.beginPath()
  ctx.moveTo(pts[0][0], yOf(0))
  pts.forEach((p) => ctx.lineTo(p[0], p[1]))
  ctx.lineTo(pts[pts.length - 1][0], yOf(0))
  ctx.closePath()
  ctx.save()
  ctx.clip()
  ctx.globalAlpha = eq.on ? 0.3 : 0.08
  ctx.fillStyle = across
  ctx.fillRect(0, 0, W, H)
  ctx.restore()

  ctx.beginPath()
  pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])))
  ctx.strokeStyle = eq.on ? across : 'rgba(255,255,255,0.35)'
  ctx.lineWidth = 2.6
  ctx.lineJoin = 'round'
  ctx.shadowColor = col(10, 60, 0.95)
  ctx.shadowBlur = eq.on ? 14 + pulse * 10 : 0
  ctx.stroke()
  ctx.shadowBlur = 0

  // a guide line under the band being touched
  const active = drag.value >= 0 ? drag.value : hover.value
  if (active >= 0) {
    const x = xOf(BANDS[active])
    const g = ctx.createLinearGradient(0, 0, 0, H)
    g.addColorStop(0, 'rgba(255,255,255,0)')
    g.addColorStop(0.5, 'rgba(255,255,255,0.22)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = g
    ctx.fillRect(x - 0.5, 0, 1, H)
  }

  // the band handles
  BANDS.forEach((f, i) => {
    const x = xOf(f)
    const y = yOf(eq.on ? eq.gains[i] : 0)
    const on = i === active
    const hue = Hu - 30 + (i / (BANDS.length - 1)) * 95
    ctx.beginPath()
    ctx.arc(x, y, on ? 8 : 6, 0, Math.PI * 2)
    ctx.fillStyle = on ? '#fff' : `hsl(${hue},90%,66%)`
    ctx.shadowColor = `hsla(${hue},100%,60%,1)`
    ctx.shadowBlur = on ? 20 : 10
    ctx.fill()
    ctx.shadowBlur = 0
    ctx.lineWidth = 2.5
    ctx.strokeStyle = 'rgba(12,14,20,0.95)'
    ctx.stroke()
    if (on) {
      ctx.beginPath()
      ctx.arc(x, y, 13, 0, Math.PI * 2)
      ctx.strokeStyle = `hsla(${hue},100%,70%,0.45)`
      ctx.lineWidth = 1.5
      ctx.stroke()
      const txt = dbText(eq.gains[i]) + ' дБ · ' + label(f) + 'Гц'
      ctx.font = '700 11px system-ui, sans-serif'
      const tw = ctx.measureText(txt).width + 16
      const tx = Math.min(W - tw - 4, Math.max(4, x - tw / 2))
      const ty = y < 40 ? y + 18 : y - 36
      ctx.fillStyle = 'rgba(6,8,12,0.85)'
      ctx.beginPath()
      ctx.roundRect(tx, ty, tw, 20, 10)
      ctx.fill()
      ctx.strokeStyle = `hsla(${hue},100%,70%,0.5)`
      ctx.lineWidth = 1
      ctx.stroke()
      ctx.fillStyle = '#fff'
      ctx.fillText(txt, tx + 8, ty + 14)
    }
  })
}

function pos(e) {
  const r = canvas.value.getBoundingClientRect()
  return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H]
}
function nearest(x) {
  let best = 0
  BANDS.forEach((f, i) => {
    if (Math.abs(xOf(f) - x) < Math.abs(xOf(BANDS[best]) - x)) best = i
  })
  return best
}
function onDown(e) {
  const [x, y] = pos(e)
  drag.value = nearest(x)
  setBand(drag.value, dbOf(y))
  canvas.value.setPointerCapture(e.pointerId)
}
function onMove(e) {
  const [x, y] = pos(e)
  if (drag.value >= 0) setBand(drag.value, dbOf(y))
  else hover.value = nearest(x)
}
function onUp() {
  drag.value = -1
}
function onWheel(e) {
  const [x] = pos(e)
  const i = nearest(x)
  hover.value = i
  setBand(i, eq.gains[i] + (e.deltaY < 0 ? 0.5 : -0.5))
}
function onDbl(e) {
  const [x] = pos(e)
  setBand(nearest(x), 0)
}

onMounted(() => {
  draw()
  if (compact) {
    place()
    window.addEventListener('resize', place)
  }
})
onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  window.removeEventListener('resize', place)
})
</script>

<template>
  <Teleport to="body" :disabled="!compact">
    <div
      ref="panel"
      class="eq-panel"
      :class="{ off: !eq.on, compact }"
      :style="compact ? dock : null"
      @click.stop
      @dblclick.stop
      @mousedown.stop
    >
      <div class="eq-inner">
        <div class="eq-head">
          <div>
            <div class="eq-title">Эквалайзер</div>
            <div class="eq-sub">{{ presetName }}</div>
          </div>
          <div class="eq-head-right">
            <button class="eq-reset" title="Сбросить всё" @click="resetEq">Сброс</button>
            <button
              class="eq-switch"
              :class="{ on: eq.on }"
              :title="eq.on ? 'Выключить (звук как есть)' : 'Включить'"
              @click="setEqOn(!eq.on)"
            >
              <span></span>
            </button>
          </div>
        </div>

        <div class="eq-screen">
          <canvas
            ref="canvas"
            class="eq-curve"
            :style="{ width: W + 'px', height: H + 'px' }"
            @pointerdown="onDown"
            @pointermove="onMove"
            @pointerup="onUp"
            @pointercancel="onUp"
            @pointerleave="hover = -1"
            @wheel.prevent="onWheel"
            @dblclick="onDbl"
          ></canvas>
          <div class="eq-freqs" :style="{ width: W + 'px' }">
            <span v-for="f in BANDS" :key="f" :style="{ left: xOf(f) + 'px' }">{{ label(f) }}</span>
          </div>
        </div>

        <div class="eq-presets">
          <button
            v-for="p in PRESETS"
            :key="p.id"
            class="eq-chip"
            :class="{ active: eq.on && eq.preset === p.id }"
            @click="applyPreset(p.id)"
          >
            {{ p.label }}
          </button>
        </div>

        <div class="eq-knobs">
          <EqKnob
            label="Бас"
            :value="eq.bass"
            :max="BASS_MAX"
            :step="0.5"
            :text="eq.bass ? '+' + eq.bass + ' дБ' : 'Выкл'"
            @change="setBass"
          />
          <EqKnob
            label="Объём 3D"
            :value="eq.width"
            :max="WIDTH_MAX"
            :step="5"
            :text="eq.width ? eq.width + '%' : 'Выкл'"
            @change="setWidth"
          />
          <button class="eq-loud" :class="{ on: eq.loud }" @click="setLoud(!eq.loud)">
            <span class="eq-loud-icon"> <i></i><i></i><i></i><i></i><i></i> </span>
            <b>Ровная громкость</b>
            <small>{{ eq.loud ? 'Тихое громче, громкое тише' : 'Выключена' }}</small>
          </button>
        </div>

        <div class="eq-row">
          <span class="eq-row-label">Анимация</span>
          <div class="eq-seg">
            <button
              v-for="s in STYLES"
              :key="s.id"
              :class="{ active: eq.style === s.id }"
              @click="setStyle(s.id)"
            >
              {{ s.label }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.eq-panel {
  --pulse: 0;
  --eq-hot: color-mix(in oklab, var(--accent), #ff3df2 55%);
  position: absolute;
  top: 44px;
  right: 0;
  z-index: 20;
  width: 408px;
  padding: 1.5px;
  overflow: hidden;
  border-radius: 22px;
  box-shadow:
    0 30px 80px rgba(0, 0, 0, 0.7),
    0 0 calc(30px + var(--pulse) * 50px) rgba(var(--accent-rgb), calc(0.15 + var(--pulse) * 0.35));
  color: #fff;
  cursor: default;
  isolation: isolate;
  animation: eq-in 0.28s cubic-bezier(0.2, 0.9, 0.25, 1.15);
}

/* the glowing border: a slowly turning ring of colour behind the inner card */
.eq-panel::before {
  content: '';
  position: absolute;
  inset: -60%;
  z-index: -1;
  background: conic-gradient(
    from 0deg,
    transparent 0deg,
    var(--accent) 60deg,
    var(--eq-hot) 120deg,
    transparent 180deg,
    transparent 200deg,
    var(--accent) 260deg,
    #3df2ff 310deg,
    transparent 360deg
  );
  animation: eq-spin 7s linear infinite;
}

.eq-panel.off::before {
  opacity: 0.25;
}

@keyframes eq-spin {
  to {
    transform: rotate(360deg);
  }
}

@keyframes eq-in {
  from {
    opacity: 0;
    transform: translateY(-10px) scale(0.96);
  }
}

.eq-inner {
  position: relative;
  padding: 16px 18px 16px;
  border-radius: 20.5px;
  background:
    radial-gradient(90% 50% at 15% 0%, rgba(var(--accent-rgb), 0.22), transparent 70%),
    radial-gradient(
      70% 40% at 100% 100%,
      color-mix(in oklab, var(--eq-hot), transparent 82%),
      transparent 70%
    ),
    linear-gradient(180deg, rgba(22, 24, 32, 0.97), rgba(12, 13, 18, 0.98));
  backdrop-filter: blur(24px);
}

.eq-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.eq-title {
  background: linear-gradient(90deg, #fff, color-mix(in oklab, var(--accent), #fff 35%));
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  font-size: 18px;
  font-weight: 800;
  letter-spacing: -0.01em;
}

.eq-sub {
  margin-top: 2px;
  color: rgba(255, 255, 255, 0.5);
  font-size: 12px;
  font-weight: 600;
}

.eq-head-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.eq-reset {
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  color: rgba(255, 255, 255, 0.6);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.eq-reset:hover {
  background: rgba(255, 255, 255, 0.12);
  color: #fff;
}

.eq-screen {
  padding: 4px 2px 0;
  border-radius: 16px;
  background:
    radial-gradient(
      80% 70% at 50% 100%,
      rgba(var(--accent-rgb), calc(0.06 + var(--pulse) * 0.12)),
      transparent
    ),
    rgba(0, 0, 0, 0.45);
  box-shadow:
    0 0 0 1px rgba(255, 255, 255, 0.06) inset,
    0 10px 30px rgba(0, 0, 0, 0.35) inset;
}

.eq-curve {
  display: block;
  margin: 0 auto;
  cursor: ns-resize;
  touch-action: none;
  transition: opacity 0.25s;
}

.eq-panel.off .eq-curve {
  opacity: 0.5;
}

.eq-freqs {
  position: relative;
  height: 20px;
  margin: 0 auto;
}

.eq-freqs span {
  position: absolute;
  top: 2px;
  transform: translateX(-50%);
  color: rgba(255, 255, 255, 0.4);
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.eq-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 14px 0 4px;
}

.eq-chip {
  height: 28px;
  padding: 0 12px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.05);
  color: rgba(255, 255, 255, 0.82);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition:
    background 0.15s,
    transform 0.15s,
    box-shadow 0.2s;
}

.eq-chip:hover {
  background: rgba(255, 255, 255, 0.11);
  transform: translateY(-1px);
}

.eq-chip.active {
  border-color: transparent;
  background: linear-gradient(135deg, var(--accent), var(--eq-hot));
  color: #fff;
  box-shadow:
    0 6px 20px rgba(var(--accent-rgb), 0.5),
    0 0 0 1px rgba(255, 255, 255, 0.2) inset;
}

.eq-knobs {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  margin-top: 14px;
  padding: 14px 6px 12px;
  border-radius: 16px;
  background: rgba(255, 255, 255, 0.035);
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.05) inset;
}

.eq-loud {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-height: 104px;
  padding: 8px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 14px;
  background: rgba(0, 0, 0, 0.25);
  color: #fff;
  cursor: pointer;
  transition:
    background 0.2s,
    box-shadow 0.2s,
    border-color 0.2s;
}

.eq-loud b {
  font-size: 12px;
}

.eq-loud small {
  color: rgba(255, 255, 255, 0.5);
  font-size: 10.5px;
  text-align: center;
}

.eq-loud.on {
  border-color: transparent;
  background: linear-gradient(
    160deg,
    rgba(var(--accent-rgb), 0.35),
    color-mix(in oklab, var(--eq-hot), transparent 70%)
  );
  box-shadow: 0 0 22px rgba(var(--accent-rgb), 0.35);
}

.eq-loud-icon {
  display: flex;
  align-items: center;
  gap: 3px;
  height: 26px;
  margin-bottom: 4px;
}

.eq-loud-icon i {
  width: 4px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.35);
  transition: height 0.3s;
}

.eq-loud-icon i:nth-child(1) {
  height: 8px;
}
.eq-loud-icon i:nth-child(2) {
  height: 22px;
}
.eq-loud-icon i:nth-child(3) {
  height: 12px;
}
.eq-loud-icon i:nth-child(4) {
  height: 26px;
}
.eq-loud-icon i:nth-child(5) {
  height: 6px;
}

.eq-loud.on .eq-loud-icon i {
  height: 16px;
  background: #fff;
  box-shadow: 0 0 8px rgba(var(--accent-rgb), 1);
}

.eq-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 14px;
}

.eq-row-label {
  color: rgba(255, 255, 255, 0.65);
  font-size: 12px;
  font-weight: 600;
}

.eq-switch {
  position: relative;
  flex: none;
  width: 44px;
  height: 24px;
  border: 0;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.16);
  cursor: pointer;
  transition: background 0.25s;
}

.eq-switch span {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.4);
  transition: transform 0.25s cubic-bezier(0.3, 1.4, 0.5, 1);
}

.eq-switch.on {
  background: linear-gradient(135deg, var(--accent), var(--eq-hot));
  box-shadow: 0 0 16px rgba(var(--accent-rgb), 0.6);
}

.eq-switch.on span {
  transform: translateX(20px);
}

.eq-seg {
  display: flex;
  padding: 3px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.05) inset;
}

.eq-seg button {
  height: 26px;
  padding: 0 11px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: rgba(255, 255, 255, 0.65);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition:
    background 0.2s,
    color 0.2s;
}

.eq-seg button:hover {
  color: #fff;
}

.eq-seg button.active {
  background: linear-gradient(135deg, var(--accent), var(--eq-hot));
  color: #fff;
  box-shadow: 0 4px 14px rgba(var(--accent-rgb), 0.45);
}

/* next to the mini player: everything a size smaller */
.eq-panel.compact {
  position: fixed;
  top: auto;
  right: auto;
  z-index: 1000;
  width: 330px;
}

.compact .eq-inner {
  padding: 12px 14px;
}

.compact .eq-head {
  margin-bottom: 8px;
}

.compact .eq-title {
  font-size: 15px;
}

.compact .eq-sub {
  font-size: 11px;
}

.compact .eq-presets {
  gap: 5px;
  margin: 10px 0 2px;
}

.compact .eq-chip {
  height: 24px;
  padding: 0 9px;
  font-size: 11px;
}

.compact .eq-knobs {
  margin-top: 10px;
  padding: 8px 4px 8px;
}

.compact .eq-knobs :deep(.knob) {
  zoom: 0.78;
}

.compact .eq-loud {
  min-height: 80px;
  padding: 6px;
}

.compact .eq-loud small {
  display: none;
}

.compact .eq-row {
  margin-top: 10px;
}

.compact .eq-row-label {
  font-size: 11px;
}

.compact .eq-seg button {
  height: 24px;
  padding: 0 8px;
  font-size: 11px;
}
</style>

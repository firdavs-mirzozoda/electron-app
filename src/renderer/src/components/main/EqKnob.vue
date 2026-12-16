<script setup>
import { computed, ref } from 'vue'

// A rotary knob: drag up/down, the mouse wheel, double click for zero.
const props = defineProps({
  label: { type: String, required: true },
  value: { type: Number, required: true },
  max: { type: Number, required: true },
  step: { type: Number, default: 1 },
  text: { type: String, default: '' }
})
const emit = defineEmits(['change'])

const SWEEP = 270
const R = 26
const C = 2 * Math.PI * R
const arcLen = (C * SWEEP) / 360
const frac = computed(() => Math.max(0, Math.min(1, props.value / props.max)))
const angle = computed(() => -135 + frac.value * SWEEP)
const turning = ref(false)

let startY = 0
let startV = 0
function down(e) {
  turning.value = true
  startY = e.clientY
  startV = props.value
  e.currentTarget.setPointerCapture(e.pointerId)
}
function move(e) {
  if (!turning.value) return
  emit('change', startV + ((startY - e.clientY) / 140) * props.max)
}
function up() {
  turning.value = false
}
function wheel(e) {
  emit('change', props.value + (e.deltaY < 0 ? props.step : -props.step))
}
</script>

<template>
  <div class="knob" :class="{ turning, lit: value > 0 }">
    <div
      class="dial"
      :title="label + ': тяни вверх-вниз · колесо мыши · двойной щелчок — 0'"
      @pointerdown="down"
      @pointermove="move"
      @pointerup="up"
      @pointercancel="up"
      @wheel.prevent="wheel"
      @dblclick="emit('change', 0)"
    >
      <svg viewBox="0 0 64 64">
        <defs>
          <linearGradient :id="'kg-' + label" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0" stop-color="var(--accent)" />
            <stop offset="1" stop-color="var(--eq-hot)" />
          </linearGradient>
        </defs>
        <circle
          cx="32"
          cy="32"
          :r="R"
          class="track"
          :stroke-dasharray="arcLen + ' ' + C"
          transform="rotate(135 32 32)"
        />
        <circle
          cx="32"
          cy="32"
          :r="R"
          class="fill"
          :stroke="'url(#kg-' + label + ')'"
          :stroke-dasharray="arcLen * frac + ' ' + C"
          transform="rotate(135 32 32)"
        />
      </svg>
      <div class="cap" :style="{ transform: `rotate(${angle}deg)` }">
        <span class="tick"></span>
      </div>
    </div>
    <div class="val">{{ text }}</div>
    <div class="lbl">{{ label }}</div>
  </div>
</template>

<style scoped>
.knob {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 84px;
  user-select: none;
}

.dial {
  position: relative;
  width: 64px;
  height: 64px;
  cursor: ns-resize;
  touch-action: none;
}

svg {
  position: absolute;
  inset: 0;
  overflow: visible;
}

.track,
.fill {
  fill: none;
  stroke-width: 4;
  stroke-linecap: round;
}

.track {
  stroke: rgba(255, 255, 255, 0.1);
}

.fill {
  filter: drop-shadow(0 0 5px rgba(var(--accent-rgb), 0.9));
  transition: stroke-dasharray 0.08s;
}

.cap {
  position: absolute;
  inset: 11px;
  border-radius: 50%;
  background:
    radial-gradient(circle at 35% 30%, rgba(255, 255, 255, 0.22), transparent 55%),
    linear-gradient(160deg, #2a2e38, #111319);
  box-shadow:
    0 6px 14px rgba(0, 0, 0, 0.55),
    0 0 0 1px rgba(255, 255, 255, 0.08) inset;
  transition:
    transform 0.08s,
    box-shadow 0.2s;
}

.knob.lit .cap {
  box-shadow:
    0 6px 14px rgba(0, 0, 0, 0.55),
    0 0 0 1px rgba(255, 255, 255, 0.1) inset,
    0 0 18px rgba(var(--accent-rgb), 0.35);
}

.tick {
  position: absolute;
  top: 5px;
  left: 50%;
  width: 3px;
  height: 10px;
  margin-left: -1.5px;
  border-radius: 2px;
  background: #fff;
  box-shadow: 0 0 6px rgba(var(--accent-rgb), 1);
}

.val {
  margin-top: 6px;
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.lbl {
  margin-top: 1px;
  color: rgba(255, 255, 255, 0.5);
  font-size: 11px;
}
</style>

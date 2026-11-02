<script setup>
import { computed } from 'vue'

const props = defineProps({
  title: { type: String, default: '' },
  percent: { type: Number, default: 0 }
})

const shown = computed(() => (isNaN(props.percent) ? 0 : Math.floor(props.percent)))

// red → orange → yellow → green as the download moves along
const barColor = computed(() => {
  const p = shown.value
  if (p <= 20) return 'red'
  if (p <= 45) return 'orange'
  if (p <= 67) return '#facf6a'
  if (p <= 80) return 'limegreen'
  return 'lime'
})
</script>

<template>
  <div class="download-progress">
    <div class="row">
      <span class="title">{{ title }}</span>
      <span class="percent">{{ shown }}%</span>
    </div>
    <div class="track">
      <span class="bar" :style="{ width: shown + '%', backgroundColor: barColor }"></span>
    </div>
  </div>
</template>

<style scoped>
.download-progress {
  position: fixed;
  left: 10px;
  bottom: 15px;
  width: 45%;
  height: 50px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  background: rgba(0, 255, 0, 0.2);
  border: 1px solid limegreen;
  border-radius: 16px;
}

.row {
  width: 95%;
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.title {
  width: 350px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.percent {
  color: white;
}

.track {
  position: relative;
  width: 95%;
  height: 10px;
  background: silver;
  border-radius: 16px;
}

.bar {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  border-radius: 16px;
  transition: all 0.4s ease;
}
</style>

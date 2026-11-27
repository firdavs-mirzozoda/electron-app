<script setup>
import { computed } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import { mdiDownload } from '@mdi/js'

const props = defineProps({
  title: { type: String, default: '' },
  percent: { type: Number, default: 0 }
})

const shown = computed(() => (isNaN(props.percent) ? 0 : Math.min(100, Math.floor(props.percent))))
</script>

<template>
  <div class="download-progress">
    <span class="icon">
      <svg-icon type="mdi" width="18" height="18" :path="mdiDownload" />
    </span>
    <div class="body">
      <div class="row">
        <span class="title" :title="title">{{ title }}</span>
        <span class="percent">{{ shown }}%</span>
      </div>
      <div class="track">
        <span class="bar" :class="{ done: shown >= 100 }" :style="{ width: shown + '%' }"></span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.download-progress {
  position: fixed;
  left: 20px;
  bottom: 20px;
  z-index: 1800;
  display: flex;
  align-items: center;
  gap: 14px;
  width: min(420px, 46vw);
  padding: 14px 16px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-lg);
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  animation: slide-in 0.3s var(--ease);
}

@keyframes slide-in {
  from {
    opacity: 0;
    transform: translateY(14px);
  }
}

.icon {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: var(--accent-soft);
  color: var(--accent-text);
}

.body {
  flex: 1;
  min-width: 0;
}

.row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 9px;
}

.title {
  overflow: hidden;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.percent {
  color: var(--text-2);
  font: 500 12px/1 var(--font-mono);
}

.track {
  height: 5px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--surface-3);
}

.bar {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--accent);
  transition:
    width 0.4s ease,
    background 0.3s ease;
}

.bar.done {
  background: var(--success);
}
</style>

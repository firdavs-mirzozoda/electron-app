<script setup>
import { onMounted, ref } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import { mdiCheckCircleOutline, mdiClose, mdiContentCut, mdiAlertCircleOutline } from '@mdi/js'

// Cuts being saved (MP4 / GIF / MP3), one card each in the lower left corner: how far
// ffmpeg got, then "done" with a button to the file. Stays when the player is closed.
const jobs = ref([]) // [{ id, title, format, percent, state, file, error }]
const FORMAT = { mp4: 'MP4', gif: 'GIF', mp3: 'MP3' }

function update(job) {
  const i = jobs.value.findIndex((j) => j.id === job.id)
  if (i < 0) jobs.value = [...jobs.value, job]
  else jobs.value = jobs.value.map((j) => (j.id === job.id ? job : j))
  // a finished card goes away by itself after a while
  if (job.state !== 'working') setTimeout(() => dismiss(job.id), 15000)
}

const dismiss = (id) => (jobs.value = jobs.value.filter((j) => j.id !== id))
const show = (file) => window.api.showInFolder(file)

onMounted(() => window.api.onClipProgress(update))
</script>

<template>
  <div v-if="jobs.length" class="jobs">
    <div v-for="j in jobs" :key="j.id" class="job" :class="j.state">
      <span class="icon">
        <svg-icon
          type="mdi"
          width="18"
          height="18"
          :path="
            j.state === 'done'
              ? mdiCheckCircleOutline
              : j.state === 'failed'
                ? mdiAlertCircleOutline
                : mdiContentCut
          "
        />
      </span>
      <div class="body">
        <div class="row">
          <span class="title" :title="j.title">{{ j.title }}</span>
          <span class="state">
            <template v-if="j.state === 'working'"
              >{{ FORMAT[j.format] }} · {{ j.percent }}%</template
            >
            <template v-else-if="j.state === 'done'">Готово</template>
            <template v-else>Ошибка</template>
          </span>
        </div>
        <div v-if="j.state !== 'failed'" class="track">
          <span class="bar" :style="{ width: j.percent + '%' }"></span>
        </div>
        <div v-else class="error" :title="j.error">{{ j.error }}</div>
      </div>
      <button v-if="j.state === 'done'" class="open" @click="show(j.file)">Показать</button>
      <button v-if="j.state !== 'working'" class="x" title="Убрать" @click="dismiss(j.id)">
        <svg-icon type="mdi" width="16" height="16" :path="mdiClose" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.jobs {
  position: fixed;
  bottom: 20px;
  left: 20px;
  z-index: 1800;
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: min(440px, 46vw);
}

.job {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 12px 12px 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-lg);
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  color: var(--text);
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

.job.done .icon {
  background: rgba(63, 207, 142, 0.14);
  color: var(--success);
}

.job.failed .icon {
  background: rgba(240, 86, 107, 0.14);
  color: var(--danger);
}

.body {
  flex: 1;
  min-width: 0;
}

.row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}

.title {
  overflow: hidden;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.state {
  flex: none;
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
  transition: width 0.3s ease;
}

.job.done .bar {
  background: var(--success);
}

.error {
  overflow: hidden;
  color: var(--danger);
  font-size: 12px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.open {
  flex: none;
  padding: 5px 12px;
  border: none;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font: 600 12px/1.3 var(--font-sans);
  cursor: pointer;
}

.x {
  display: flex;
  flex: none;
  padding: 4px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}

.x:hover {
  background: var(--surface-2);
  color: var(--text);
}
</style>

<script setup>
import SvgIcon from '@jamescoyle/vue-icon'
import { mdiClose, mdiPlay } from '@mdi/js'
import { fmtTime } from '../../lib/format'

// A row of the start screen: "continue watching", "watch later" or the queue.
defineProps({
  title: { type: String, required: true },
  items: { type: Array, required: true },
  // items carry time / duration: show how far they were watched
  withProgress: Boolean,
  // an extra button next to the title, e.g. "clear the queue"
  action: { type: String, default: '' }
})
const emit = defineEmits(['open', 'remove', 'action'])
</script>

<template>
  <section class="row">
    <header>
      <h3>{{ title }}</h3>
      <span class="count">{{ items.length }}</span>
      <button v-if="action" class="row-action" @click="emit('action')">{{ action }}</button>
    </header>
    <div class="strip">
      <article v-for="it in items" :key="it.id" class="card" @click="emit('open', it)">
        <div class="thumb">
          <img v-if="it.img" :src="it.img" alt="" loading="lazy" draggable="false" />
          <span class="play"><svg-icon type="mdi" width="22" height="22" :path="mdiPlay" /></span>
          <span v-if="withProgress" class="left"
            >осталось {{ fmtTime(it.duration - it.time) }}</span
          >
          <span v-else-if="it.durations" class="left">{{ it.durations }}</span>
          <div v-if="withProgress" class="bar">
            <i :style="{ width: (it.time / it.duration) * 100 + '%' }"></i>
          </div>
          <button class="remove" title="Убрать" @click.stop="emit('remove', it)">
            <svg-icon type="mdi" width="15" height="15" :path="mdiClose" />
          </button>
        </div>
        <p :title="it.title">{{ it.title }}</p>
      </article>
    </div>
  </section>
</template>

<style scoped>
.row {
  margin-top: 30px;
}

header {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}

h3 {
  font-size: 17px;
  font-weight: 650;
  letter-spacing: -0.02em;
}

.count {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--text-2);
  font: 500 12px/18px var(--font-mono);
}

.row-action {
  margin-left: auto;
  padding: 4px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: transparent;
  color: var(--text-2);
  font: 500 12px/1.4 var(--font-sans);
  cursor: pointer;
}

.row-action:hover {
  color: var(--text);
  border-color: var(--border-strong);
}

.strip {
  display: grid;
  grid-auto-columns: 250px;
  grid-auto-flow: column;
  gap: 16px;
  padding-bottom: 8px;
  overflow-x: auto;
}

.card {
  min-width: 0;
  cursor: pointer;
}

.thumb {
  position: relative;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface-2);
}

.thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 0.4s var(--ease);
}

.card:hover .thumb img {
  transform: scale(1.05);
}

.play {
  position: absolute;
  top: 50%;
  left: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 42px;
  height: 42px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  opacity: 0;
  transform: translate(-50%, -50%) scale(0.85);
  transition:
    opacity 0.2s ease,
    transform 0.2s var(--ease);
}

.card:hover .play {
  opacity: 1;
  transform: translate(-50%, -50%) scale(1);
}

.left {
  position: absolute;
  right: 6px;
  bottom: 8px;
  padding: 1px 6px;
  border-radius: 6px;
  background: rgba(8, 9, 12, 0.78);
  color: #fff;
  font: 500 11px/17px var(--font-mono);
}

.bar {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 3px;
  background: rgba(255, 255, 255, 0.25);
}

.bar i {
  display: block;
  height: 100%;
  background: var(--accent);
}

.remove {
  position: absolute;
  top: 6px;
  right: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 50%;
  background: rgba(8, 9, 12, 0.7);
  color: #fff;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s ease;
}

.card:hover .remove {
  opacity: 1;
}

p {
  display: -webkit-box;
  margin-top: 8px;
  overflow: hidden;
  color: var(--text);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.35;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
</style>

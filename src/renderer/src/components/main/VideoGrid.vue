<script setup>
import SvgIcon from '@jamescoyle/vue-icon'
import { mdiDownload, mdiPause, mdiPlay } from '@mdi/js'
import { QUALITIES } from '../../composables/useDownloads'
import { fmtTime } from '../../lib/format'

defineProps({
  videos: { type: Array, required: true },
  // the video open in the player, with its playback state
  currentId: { type: String, default: '' },
  playing: Boolean,
  time: { type: Number, default: 0 },
  duration: { type: Number, default: 0 }
})
const emit = defineEmits(['select', 'download'])

function onDownloadChange(video, e) {
  emit('download', video, e.target.value)
  e.target.selectedIndex = 0
}
</script>

<template>
  <div class="videos">
    <div v-for="video in videos" :key="video.id" class="video-card" @click="emit('select', video)">
      <div class="thumb-wrap">
        <img :src="video.img" class="thumb" loading="lazy" />
        <div class="play-overlay">
          <svg-icon
            type="mdi"
            viewBox="0 0 24 24"
            width="48"
            height="48"
            fill="white"
            :path="video.id === currentId && playing ? mdiPause : mdiPlay"
          />
        </div>
        <span class="duration" :class="{ blink: video.id === currentId && !playing }">
          {{ video.id === currentId ? `${fmtTime(time)}/${fmtTime(duration)}` : video.durations }}
        </span>
        <div class="download">
          <button @click.stop>
            <svg-icon
              type="mdi"
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="white"
              :path="mdiDownload"
            />
          </button>
          <select @click.stop @change.stop="onDownloadChange(video, $event)">
            <option value="" hidden>скачать</option>
            <option v-for="q in QUALITIES" :key="q" :value="q">{{ q }}p</option>
          </select>
        </div>
      </div>
      <div class="video-info">
        <h3 class="video-title">{{ video.title.trim() }}</h3>
      </div>
    </div>
  </div>
</template>

<style scoped>
.videos {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 24px;
  padding: 24px;
}

.video-card {
  cursor: pointer;
  border-radius: 12px;
  overflow: hidden;
  background: rgba(128, 128, 128, 0.06);
  transition:
    transform 0.2s ease,
    box-shadow 0.2s ease;
}

.video-card:hover {
  transform: translateY(-4px);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15);
}

.thumb-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  background: #000;
}

.thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.play-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0);
  opacity: 0;
  transition:
    background 0.2s ease,
    opacity 0.2s ease;
}

.video-card:hover .play-overlay {
  background: rgba(0, 0, 0, 0.35);
  opacity: 1;
}

.duration {
  position: absolute;
  bottom: 2px;
  left: 2px;
  padding: 0 6px;
  background-color: rgb(50, 50, 50);
  color: #fff;
}

.blink {
  animation: blink 1s infinite;
}

@keyframes blink {
  50% {
    opacity: 0;
  }
}

.download {
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: flex;
  box-shadow: 0 0 50px 14px black;
}

.download button {
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background-color: green;
  color: white;
  font-size: 18px;
}

.download select {
  appearance: none;
  padding: 5px 10px;
  border: 1px solid green;
  background-color: transparent;
  color: white;
  text-shadow: 0 0 7px rgb(0, 0, 0);
  outline: none;
}

.download option {
  color: green;
}

.video-info {
  padding: 12px 14px 16px;
}

.video-title {
  font-size: 15px;
  font-weight: 600;
  line-height: 1.35;
  margin: 0 0 6px;
}
</style>

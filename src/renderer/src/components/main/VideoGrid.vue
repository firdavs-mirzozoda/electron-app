<script setup>
import SvgIcon from '@jamescoyle/vue-icon'
import {
  mdiClockCheckOutline,
  mdiClockOutline,
  mdiDownload,
  mdiPause,
  mdiPlay,
  mdiPlaylistCheck,
  mdiPlaylistPlus
} from '@mdi/js'
import { QUALITIES } from '../../composables/useDownloads'
import { useLibrary } from '../../composables/useLibrary'
import { useSites } from '../../composables/useSites'
import { fmtTime } from '../../lib/format'

const lib = useLibrary()
const { activeSiteId } = useSites()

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
    <article
      v-for="(video, i) in videos"
      :key="video.id"
      class="video-card"
      :class="{ current: video.id === currentId }"
      :style="{ '--i': Math.min(i, 14) }"
      @click="emit('select', video)"
    >
      <div class="thumb-wrap">
        <img :src="video.img" class="thumb" loading="lazy" draggable="false" />
        <div class="play-overlay">
          <span class="play-btn">
            <svg-icon
              type="mdi"
              width="26"
              height="26"
              fill="currentColor"
              :path="video.id === currentId && playing ? mdiPause : mdiPlay"
            />
          </span>
        </div>

        <span v-if="video.id === currentId" class="now">
          <span class="bars" :class="{ paused: !playing }"><i></i><i></i><i></i></span>
          {{ playing ? 'Играет' : 'Пауза' }}
        </span>

        <span class="duration">
          {{ video.id === currentId ? `${fmtTime(time)} / ${fmtTime(duration)}` : video.durations }}
        </span>

        <label class="download" title="Скачать" @click.stop>
          <svg-icon type="mdi" width="18" height="18" fill="currentColor" :path="mdiDownload" />
          <select @click.stop @change.stop="onDownloadChange(video, $event)">
            <option value="" hidden>скачать</option>
            <option v-for="q in QUALITIES" :key="q" :value="q">{{ q }}p</option>
          </select>
        </label>

        <div class="lib-btns" @click.stop>
          <button
            :class="{ on: lib.isLater(video.id) }"
            :title="lib.isLater(video.id) ? 'Убрать из «Смотреть позже»' : 'Смотреть позже'"
            @click.stop="lib.toggleLater(video, activeSiteId)"
          >
            <svg-icon
              type="mdi"
              width="17"
              height="17"
              fill="currentColor"
              :path="lib.isLater(video.id) ? mdiClockCheckOutline : mdiClockOutline"
            />
          </button>
          <button
            :class="{ on: lib.inQueue(video.id) }"
            :title="lib.inQueue(video.id) ? 'Убрать из очереди' : 'Добавить в очередь'"
            @click.stop="
              lib.inQueue(video.id)
                ? lib.removeFromQueue(video.id)
                : lib.enqueue(video, activeSiteId)
            "
          >
            <svg-icon
              type="mdi"
              width="17"
              height="17"
              fill="currentColor"
              :path="lib.inQueue(video.id) ? mdiPlaylistCheck : mdiPlaylistPlus"
            />
          </button>
        </div>

        <div
          v-if="video.id === currentId && duration"
          class="progress"
          :style="{ width: (time / duration) * 100 + '%' }"
        ></div>
      </div>
      <div class="video-info">
        <h3 class="video-title" :title="video.title.trim()">{{ video.title.trim() }}</h3>
      </div>
    </article>
  </div>
</template>

<style scoped>
.videos {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
  gap: 22px;
  padding: 18px 0;
}

.video-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--surface);
  cursor: pointer;
  animation: card-in 0.45s var(--ease) both;
  animation-delay: calc(var(--i) * 35ms);
  transition:
    transform 0.25s var(--ease),
    border-color 0.2s ease,
    box-shadow 0.25s ease;
}

@keyframes card-in {
  from {
    opacity: 0;
    transform: translateY(14px) scale(0.98);
  }
}

.video-card:hover {
  border-color: var(--border-strong);
  box-shadow: var(--shadow-card);
  transform: translateY(-4px);
}

.video-card.current {
  border-color: rgba(var(--accent-rgb), 0.65);
  box-shadow: 0 0 0 1px rgba(var(--accent-rgb), 0.35);
}

.thumb-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  background: var(--surface-2);
}

.thumb {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 0.5s var(--ease);
}

.video-card:hover .thumb {
  transform: scale(1.045);
}

.play-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(transparent 40%, rgba(0, 0, 0, 0.5));
  opacity: 0;
  transition: opacity 0.2s ease;
}

.video-card:hover .play-overlay,
.video-card.current .play-overlay {
  opacity: 1;
}

.play-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 54px;
  height: 54px;
  border-radius: 50%;
  background: var(--accent);
  color: var(--on-accent);
  box-shadow: 0 10px 30px rgba(var(--accent-rgb), 0.55);
  transform: scale(0.8);
  transition: transform 0.25s var(--ease);
}

.video-card:hover .play-btn,
.video-card.current .play-btn {
  transform: scale(1);
}

.duration {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(8, 9, 12, 0.78);
  backdrop-filter: blur(6px);
  color: #fff;
  font: 500 11px/18px var(--font-mono);
}

.now {
  position: absolute;
  top: 8px;
  left: 8px;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 3px 10px 3px 8px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--on-accent);
  font-size: 11px;
  font-weight: 600;
}

.bars {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  height: 11px;
}

.bars i {
  display: block;
  width: 2.5px;
  height: 100%;
  border-radius: 1px;
  background: currentColor;
  transform-origin: bottom;
  animation: bar 0.9s ease-in-out infinite;
}

.bars i:nth-child(2) {
  animation-delay: -0.3s;
}

.bars i:nth-child(3) {
  animation-delay: -0.6s;
}

.bars.paused i {
  animation-play-state: paused;
  transform: scaleY(0.35);
}

@keyframes bar {
  0%,
  100% {
    transform: scaleY(0.3);
  }

  50% {
    transform: scaleY(1);
  }
}

.progress {
  position: absolute;
  left: 0;
  bottom: 0;
  height: 3px;
  background: var(--accent);
}

/* The native <select> is laid invisibly over the button, so a click opens the quality list. */
.download {
  position: absolute;
  top: 8px;
  right: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: rgba(8, 9, 12, 0.72);
  backdrop-filter: blur(6px);
  color: #fff;
  opacity: 0;
  transform: translateY(-4px);
  transition:
    opacity 0.2s ease,
    transform 0.2s var(--ease),
    background 0.15s ease;
}

.video-card:hover .download {
  opacity: 1;
  transform: none;
}

.lib-btns {
  position: absolute;
  top: 46px;
  right: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  opacity: 0;
  transform: translateY(-4px);
  transition:
    opacity 0.2s ease,
    transform 0.2s var(--ease);
}

.video-card:hover .lib-btns {
  opacity: 1;
  transform: none;
}

.lib-btns button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: none;
  border-radius: 50%;
  background: rgba(8, 9, 12, 0.72);
  backdrop-filter: blur(6px);
  color: #fff;
  cursor: pointer;
  transition: background 0.15s ease;
}

.lib-btns button:hover,
.lib-btns button.on {
  background: var(--accent);
}

.download:hover {
  background: var(--accent);
}

.download select {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: none;
  opacity: 0;
  cursor: pointer;
}

.video-info {
  padding: 13px 14px 15px;
}

.video-title {
  display: -webkit-box;
  overflow: hidden;
  color: var(--text);
  font-size: 14px;
  font-weight: 550;
  line-height: 1.4;
  letter-spacing: -0.005em;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
</style>

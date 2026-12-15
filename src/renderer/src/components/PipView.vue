<script setup>
import { onMounted, ref, shallowRef } from 'vue'
import VideoPlayer from './main/VideoPlayer.vue'

// The floating always-on-top window: only the player. The main window sends what to play
// (window.api.onPipSource); this window reports where it is, so closing it or "back to
// the app" continues from the same moment.
const payload = shallowRef(null)
const key = ref(0)
const playerRef = ref(null)

let lastSent = 0
function onProgress(time) {
  if (Date.now() - lastSent < 1000) return
  lastSent = Date.now()
  window.api.pipState({ time })
}

// "back to the app": the main window takes over from here
const back = (time) => window.api.pipBack({ time })

function close() {
  window.api.pipState({ time: playerRef.value?.currentTime() || 0 })
  window.api.pipClose()
}

onMounted(() => {
  document.documentElement.dataset.theme = 'dark'
  window.api.onPipSource((p) => {
    payload.value = p
    key.value++
  })
})
</script>

<template>
  <VideoPlayer
    v-if="payload"
    :key="key"
    ref="playerRef"
    floating
    :source="payload.source"
    @close="close"
    @back="back"
    @progress="onProgress"
  />
</template>

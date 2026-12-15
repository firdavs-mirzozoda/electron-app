<script setup>
import { onMounted } from 'vue'
import View from './components/main/View.vue'
import PipView from './components/PipView.vue'

// the same page serves the floating player window (opened with #pip)
const isPip = location.hash === '#pip'
import electronIconUrl from './assets/electron.svg'

// On Windows/Linux the title bar and taskbar show Electron's own generic icon
// until the window is given a real one. nativeImage (main process) can't
// rasterize SVG, but Chromium's <canvas> can — draw it once here and hand the
// resulting PNG to main to set as the window icon, no image library needed.
onMounted(() => {
  if (!window.api?.setAppIcon) return
  const img = new Image()
  img.onload = () => {
    const size = 256
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0, size, size)
    try {
      window.api.setAppIcon(canvas.toDataURL('image/png'))
    } catch (e) {
      console.warn('app icon: could not export canvas', e)
    }
  }
  img.onerror = (e) => console.warn('app icon: failed to load electron.svg', e)
  img.src = electronIconUrl
})
</script>
<template>
  <PipView v-if="isPip" />
  <View v-else />
</template>

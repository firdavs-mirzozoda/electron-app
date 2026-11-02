<script setup>
import { computed, onMounted, ref } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import {
  mdiClose,
  mdiCog,
  mdiLoading,
  mdiMagnify,
  mdiMicrophone,
  mdiToggleSwitch,
  mdiToggleSwitchOffOutline,
  mdiWindowClose,
  mdiWindowMaximize,
  mdiWindowMinimize,
  mdiWindowRestore
} from '@mdi/js'
import { useSearchHistory } from '../../composables/useSearchHistory'
import { useSites } from '../../composables/useSites'

defineProps({
  dark: Boolean,
  shazamState: { type: String, default: 'idle' }
})
const query = defineModel('query', { type: String, default: '' })
const emit = defineEmits(['search', 'shazam', 'settings', 'toggle-theme'])

const { sites, activeSiteId } = useSites()
const { history, removeFromHistory } = useSearchHistory()

// Suggestions show only while typing, so the list never covers the results.
const suggestOpen = ref(false)
const suggestions = computed(() => {
  const text = query.value.trim().toLowerCase()
  if (!suggestOpen.value || !text) return []
  return history.value.filter((item) => item.toLowerCase().includes(text))
})

function submit() {
  suggestOpen.value = false
  emit('search', query.value)
}

function pickSuggestion(text) {
  suggestOpen.value = false
  emit('search', text)
  query.value = ''
}

const SHAZAM_TITLES = {
  idle: 'Что за трек? (микрофон)',
  listening: 'Слушаю… нажми ещё раз, чтобы распознать сейчас',
  recognizing: 'Распознаю…'
}

/* ------------------------------------------------------------------ *
 *  Custom window controls (replace the native title-bar-overlay buttons,
 *  which dim on window blur and can't be restyled to match the rest of
 *  this — always fully opaque — toolbar).
 * ------------------------------------------------------------------ */
const isMaximized = ref(false)
const { minimize, maximize, close } = window.api
onMounted(() => {
  window.api
    .isMaximized()
    .then((v) => {
      isMaximized.value = !!v
    })
    .catch(() => {})
  window.api.onMaximizeChange((v) => {
    isMaximized.value = !!v
  })
})
</script>

<template>
  <div class="nav">
    <select v-model="activeSiteId" class="source-select" title="Источник">
      <option v-for="s in sites" :key="s.id" :value="s.id">{{ s.name }}</option>
    </select>
    <div class="search">
      <input
        v-model="query"
        type="search"
        placeholder="Search..."
        @input="suggestOpen = true"
        @blur="suggestOpen = false"
        @keyup.enter="submit"
      />
      <button @click="submit">
        <svg-icon type="mdi" :path="mdiMagnify" />
      </button>
    </div>
    <!-- mousedown.prevent keeps focus in the input, so blur doesn't close the list mid-click -->
    <div v-if="suggestions.length" class="suggest" :class="{ dark }">
      <ul>
        <li v-for="s in suggestions" :key="s" @mousedown.prevent="pickSuggestion(s)">
          <span>{{ s }}</span>
          <button @mousedown.prevent.stop="removeFromHistory(s)">
            <svg-icon type="mdi" :path="mdiClose" />
          </button>
        </li>
      </ul>
    </div>
    <button
      class="icon-btn shazam-btn"
      :class="{ listening: shazamState === 'listening', busy: shazamState === 'recognizing' }"
      :title="SHAZAM_TITLES[shazamState]"
      @click="emit('shazam')"
    >
      <svg-icon
        v-if="shazamState === 'recognizing'"
        type="mdi"
        width="24"
        height="24"
        class="spin"
        :path="mdiLoading"
      />
      <svg-icon v-else type="mdi" width="24" height="24" :path="mdiMicrophone" />
    </button>
    <button class="icon-btn" title="Настройка сайтов" @click="emit('settings')">
      <svg-icon type="mdi" width="26" height="26" :path="mdiCog" />
    </button>
    <div class="toggle" title="Тема" @click="emit('toggle-theme')">
      <svg-icon
        type="mdi"
        width="34"
        height="34"
        :path="dark ? mdiToggleSwitch : mdiToggleSwitchOffOutline"
      />
    </div>
    <div class="win-controls">
      <button class="win-btn" title="Свернуть" @click="minimize">
        <svg-icon type="mdi" width="16" height="16" fill="currentColor" :path="mdiWindowMinimize" />
      </button>
      <button
        class="win-btn"
        :title="isMaximized ? 'Восстановить' : 'Развернуть'"
        @click="maximize"
      >
        <svg-icon
          type="mdi"
          width="16"
          height="16"
          fill="currentColor"
          :path="isMaximized ? mdiWindowRestore : mdiWindowMaximize"
        />
      </button>
      <button class="win-btn close" title="Закрыть" @click="close">
        <svg-icon type="mdi" width="16" height="16" fill="currentColor" :path="mdiWindowClose" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.nav {
  display: flex;
  align-items: center;
  padding: 14px 24px;
  border-bottom: 1px solid rgba(128, 128, 128, 0.25);
  position: sticky;
  top: 0;
  margin: 0;
  background: inherit;
  z-index: 10;
  -webkit-app-region: drag;
}

.nav .icon-btn {
  margin-left: 8px;
}

.source-select {
  -webkit-app-region: no-drag;
  margin-right: 12px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid rgba(128, 128, 128, 0.4);
  background: inherit;
  color: inherit;
  font-size: 13px;
  cursor: pointer;
  outline: none;
}

.source-select option {
  color: #f0f0f0;
}

.search {
  flex: 1;
  max-width: 600px;
  -webkit-app-region: no-drag;
  display: flex;
  align-items: center;
  border: 1px solid rgba(128, 128, 128, 0.4);
  border-radius: 999px;
  overflow: hidden;
  background: transparent;
}

.search input {
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  color: inherit;
  font-size: 14px;
}

.search button {
  border: none;
  background: none;
  padding: 0 16px;
  cursor: pointer;
  display: flex;
  align-items: center;
  color: inherit;
  transition: background 0.2s ease;
}

.search button:hover {
  background: rgba(128, 128, 128, 0.25);
}

.suggest {
  -webkit-app-region: no-drag;
  position: absolute;
  top: 52px;
  left: 140px;
  width: 560px;
  max-height: 260px;
  overflow: auto;
  background: #fff;
  color: #0f0f0f;
  border: 1px solid rgba(128, 128, 128, 0.4);
  border-radius: 10px;
  z-index: 20;
}

.suggest.dark {
  background: #1c1c1c;
  color: #f1f1f1;
}

.suggest ul {
  padding: 0;
  margin: 0;
}

.suggest li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  list-style: none;
  padding: 8px 12px;
  cursor: pointer;
}

.suggest li:hover {
  background: rgba(128, 128, 128, 0.18);
}

.suggest button {
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.shazam-btn.listening {
  color: #ff5c5c;
  opacity: 1;
  animation: shazam-pulse 1s ease-in-out infinite;
}

.shazam-btn.busy {
  opacity: 1;
}

@keyframes shazam-pulse {
  0%,
  100% {
    transform: scale(1);
  }

  50% {
    transform: scale(1.18);
  }
}

.toggle {
  -webkit-app-region: no-drag;
  display: flex;
  align-items: center;
  cursor: pointer;
  color: inherit;
  opacity: 0.85;
  transition: opacity 0.2s ease;
}

.toggle:hover {
  opacity: 1;
}

.win-controls {
  -webkit-app-region: no-drag;
  display: flex;
  align-items: stretch;
  height: 32px;
  /* fill the full nav height, flush to the window's top-right corner */
  margin: -14px -24px -14px auto;
}

.win-btn {
  -webkit-app-region: no-drag;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  opacity: 0.85;
  transition:
    background 0.15s ease,
    opacity 0.15s ease;
}

.win-btn:hover {
  background: rgba(128, 128, 128, 0.25);
  opacity: 1;
}

.win-btn.close:hover {
  background: #e81123;
  color: #fff;
  opacity: 1;
}
</style>

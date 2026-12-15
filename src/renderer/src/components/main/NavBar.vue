<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import {
  mdiClose,
  mdiCogOutline,
  mdiLink,
  mdiLoading,
  mdiMagnify,
  mdiMicrophone,
  mdiMovieSearchOutline,
  mdiPlayBoxOutline,
  mdiTelevisionClassic,
  mdiWeatherNight,
  mdiWeatherSunny,
  mdiWindowClose,
  mdiWindowMaximize,
  mdiWindowMinimize,
  mdiWindowRestore
} from '@mdi/js'
import { useSearchHistory } from '../../composables/useSearchHistory'
import { useSites } from '../../composables/useSites'

const props = defineProps({
  dark: Boolean,
  shazamState: { type: String, default: 'idle' }
})
const query = defineModel('query', { type: String, default: '' })
// 'video' (search the sources) or 'tv' (live channels of every country)
const mode = defineModel('mode', { type: String, default: 'video' })
const emit = defineEmits(['search', 'shazam', 'song-link', 'movie', 'settings', 'toggle-theme'])

// The mic button offers two ways to find a song: what the computer plays now, or the
// music of a video behind a link. While listening, a click finishes early as before.
const micMenu = ref(false)
const micWrap = ref(null)
function onMic() {
  if (props.shazamState !== 'idle') emit('shazam')
  else micMenu.value = !micMenu.value
}
function micChoice(what) {
  micMenu.value = false
  emit(what)
}
function closeMicMenu(e) {
  if (micMenu.value && !micWrap.value?.contains(e.target)) micMenu.value = false
}

const { sites, activeSiteId } = useSites()
const { history, removeFromHistory } = useSearchHistory()

const inputEl = ref(null)

// Suggestions show only while typing, so the list never covers the results.
const suggestOpen = ref(false)
const suggestions = computed(() => {
  const text = query.value.trim().toLowerCase()
  if (!suggestOpen.value || !text) return []
  return history.value.filter((item) => item.toLowerCase().includes(text)).slice(0, 8)
})

function submit() {
  suggestOpen.value = false
  emit('search', query.value)
}

function pickSuggestion(text) {
  suggestOpen.value = false
  query.value = text
  emit('search', text)
}

function clearQuery() {
  query.value = ''
  inputEl.value?.focus()
}

const SHAZAM_TITLES = {
  idle: 'Что за трек? Слушаю то, что играет на компьютере',
  listening: 'Слушаю… нажми ещё раз, чтобы распознать сейчас',
  recognizing: 'Распознаю…'
}

// Ctrl+K or "/" jumps to the search box from anywhere.
function onHotkey(e) {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    inputEl.value?.focus()
    inputEl.value?.select()
  } else if (e.key === '/' && !typing) {
    e.preventDefault()
    inputEl.value?.focus()
  }
}

/* ------------------------------------------------------------------ *
 *  Custom window controls (the window is frameless).
 * ------------------------------------------------------------------ */
const isMaximized = ref(false)
const { minimize, maximize, close } = window.api
onMounted(() => {
  window.addEventListener('keydown', onHotkey)
  window.addEventListener('mousedown', closeMicMenu)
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
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onHotkey)
  window.removeEventListener('mousedown', closeMicMenu)
})
</script>

<template>
  <header class="header">
    <div class="top">
      <div class="brand">
        <svg class="logo" viewBox="0 0 32 32" aria-hidden="true">
          <rect width="32" height="32" rx="9" fill="var(--accent)" />
          <path
            d="M12.5 9.8v12.4a1 1 0 0 0 1.5.86l10-6.2a1 1 0 0 0 0-1.72l-10-6.2a1 1 0 0 0-1.5.86z"
            fill="#fff"
          />
        </svg>
        <span class="wordmark">media<i>.</i></span>
      </div>

      <div class="search-wrap">
        <div class="search" :class="{ filled: query }">
          <svg-icon class="lead" type="mdi" width="20" height="20" :path="mdiMagnify" />
          <input
            ref="inputEl"
            v-model="query"
            type="text"
            spellcheck="false"
            :placeholder="mode === 'tv' ? 'Поиск канала или страны' : 'Поиск видео'"
            @input="suggestOpen = true"
            @blur="suggestOpen = false"
            @keyup.enter="submit"
            @keydown.esc="$event.target.blur()"
          />
          <button v-if="query" class="clear" title="Очистить" @click="clearQuery">
            <svg-icon type="mdi" width="16" height="16" :path="mdiClose" />
          </button>
          <kbd v-else class="hint">Ctrl K</kbd>
          <button class="go" @click="submit">Найти</button>
        </div>
        <!-- mousedown.prevent keeps focus in the input, so blur doesn't close the list mid-click -->
        <ul v-if="suggestions.length" class="suggest">
          <li v-for="s in suggestions" :key="s" @mousedown.prevent="pickSuggestion(s)">
            <svg-icon type="mdi" width="16" height="16" :path="mdiMagnify" />
            <span>{{ s }}</span>
            <button title="Убрать из истории" @mousedown.prevent.stop="removeFromHistory(s)">
              <svg-icon type="mdi" width="16" height="16" :path="mdiClose" />
            </button>
          </li>
        </ul>
      </div>

      <div class="actions">
        <button
          class="icon-btn"
          title="Какой это фильм? Найду по кадру, ссылке или файлу"
          @click="emit('movie')"
        >
          <svg-icon type="mdi" width="20" height="20" :path="mdiMovieSearchOutline" />
        </button>
        <div ref="micWrap" class="mic-wrap">
          <button
            class="icon-btn shazam-btn"
            :class="{
              listening: shazamState === 'listening',
              busy: shazamState === 'recognizing',
              open: micMenu
            }"
            :title="SHAZAM_TITLES[shazamState]"
            @click="onMic"
          >
            <svg-icon
              v-if="shazamState === 'recognizing'"
              type="mdi"
              width="20"
              height="20"
              class="spin"
              :path="mdiLoading"
            />
            <svg-icon v-else type="mdi" width="20" height="20" :path="mdiMicrophone" />
          </button>
          <div v-if="micMenu" class="mic-menu">
            <div class="mic-title">Какая это песня?</div>
            <button @click="micChoice('shazam')">
              <svg-icon type="mdi" width="18" height="18" :path="mdiMicrophone" />
              <span>
                <strong>Что сейчас играет</strong>
                <small>Звук компьютера или микрофон</small>
              </span>
            </button>
            <button @click="micChoice('song-link')">
              <svg-icon type="mdi" width="18" height="18" :path="mdiLink" />
              <span>
                <strong>По ссылке или из файла</strong>
                <small>Музыка из видео или аудиофайла</small>
              </span>
            </button>
          </div>
        </div>
        <button class="icon-btn" title="Источники" @click="emit('settings')">
          <svg-icon type="mdi" width="20" height="20" :path="mdiCogOutline" />
        </button>
        <button
          class="icon-btn"
          :title="dark ? 'Светлая тема' : 'Тёмная тема'"
          @click="emit('toggle-theme')"
        >
          <svg-icon
            type="mdi"
            width="20"
            height="20"
            :path="dark ? mdiWeatherSunny : mdiWeatherNight"
          />
        </button>
      </div>

      <div class="win-controls">
        <button class="win-btn" title="Свернуть" @click="minimize">
          <svg-icon
            type="mdi"
            width="15"
            height="15"
            fill="currentColor"
            :path="mdiWindowMinimize"
          />
        </button>
        <button
          class="win-btn"
          :title="isMaximized ? 'Восстановить' : 'Развернуть'"
          @click="maximize"
        >
          <svg-icon
            type="mdi"
            width="15"
            height="15"
            fill="currentColor"
            :path="isMaximized ? mdiWindowRestore : mdiWindowMaximize"
          />
        </button>
        <button class="win-btn close" title="Закрыть" @click="close">
          <svg-icon type="mdi" width="15" height="15" fill="currentColor" :path="mdiWindowClose" />
        </button>
      </div>
    </div>

    <nav class="sources" aria-label="Источники">
      <div class="modes" role="tablist">
        <button
          class="mode"
          :class="{ active: mode === 'video' }"
          role="tab"
          :aria-selected="mode === 'video'"
          @click="mode = 'video'"
        >
          <svg-icon type="mdi" width="16" height="16" :path="mdiPlayBoxOutline" />
          Видео
        </button>
        <button
          class="mode"
          :class="{ active: mode === 'tv' }"
          role="tab"
          :aria-selected="mode === 'tv'"
          @click="mode = 'tv'"
        >
          <svg-icon type="mdi" width="16" height="16" :path="mdiTelevisionClassic" />
          ТВ
        </button>
      </div>
      <template v-if="mode === 'video'">
        <span class="sources-sep"></span>
        <span class="sources-label">Источник</span>
      </template>
      <button
        v-for="s in mode === 'video' ? sites : []"
        :key="s.id"
        class="chip"
        :class="{ active: s.id === activeSiteId }"
        @click="activeSiteId = s.id"
      >
        {{ s.name }}
      </button>
    </nav>
  </header>
</template>

<style scoped>
.header {
  position: sticky;
  top: 0;
  z-index: 10;
  background: var(--bg-glass);
  backdrop-filter: blur(18px) saturate(1.4);
  border-bottom: 1px solid var(--border);
}

.top {
  display: flex;
  align-items: center;
  gap: 20px;
  height: var(--header-h);
  padding: 0 0 0 24px;
  -webkit-app-region: drag;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 132px;
}

.logo {
  width: 28px;
  height: 28px;
  filter: drop-shadow(0 4px 10px rgba(var(--accent-rgb), 0.45));
}

.wordmark {
  font-size: 19px;
  font-weight: 700;
  letter-spacing: -0.03em;
}

.wordmark i {
  color: var(--accent);
  font-style: normal;
}

.search-wrap {
  position: relative;
  flex: 1;
  max-width: 680px;
  margin: 0 auto;
  -webkit-app-region: no-drag;
}

.search {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 42px;
  padding: 0 5px 0 14px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}

.search:hover {
  border-color: var(--border-strong);
}

.search:focus-within {
  border-color: rgba(var(--accent-rgb), 0.7);
  box-shadow: 0 0 0 4px rgba(var(--accent-rgb), 0.15);
}

.search .lead {
  flex: none;
  color: var(--text-3);
}

.search input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font: 400 14px/1 var(--font-sans);
}

.search input::placeholder {
  color: var(--text-3);
}

.search .clear {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 50%;
  background: var(--surface-3);
  color: var(--text-2);
  cursor: pointer;
}

.search .clear:hover {
  color: var(--text);
}

.search .go {
  flex: none;
  height: 32px;
  padding: 0 16px;
  border: none;
  border-radius: 999px;
  background: var(--accent);
  color: var(--on-accent);
  font: 600 13px/1 var(--font-sans);
  cursor: pointer;
  transition: filter 0.15s ease;
}

.search .go:hover {
  filter: brightness(1.12);
}

.suggest {
  position: absolute;
  top: 48px;
  left: 0;
  right: 0;
  padding: 6px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-lg);
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  animation: pop 0.14s var(--ease);
}

@keyframes pop {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
}

.suggest li {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
  border-radius: var(--r-sm);
  color: var(--text-2);
  font-size: 14px;
  cursor: pointer;
}

.suggest li span {
  flex: 1;
  overflow: hidden;
  color: var(--text);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.suggest li:hover {
  background: var(--surface-2);
}

.suggest li button {
  display: flex;
  padding: 3px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}

.suggest li button:hover {
  background: var(--surface-3);
  color: var(--text);
}

.actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.mic-wrap {
  position: relative;
}

.shazam-btn.open {
  background: var(--surface-2);
  color: var(--text);
}

.mic-menu {
  position: absolute;
  top: 44px;
  right: -6px;
  z-index: 30;
  width: 290px;
  padding: 6px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-lg);
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  animation: pop 0.14s var(--ease);
}

.mic-title {
  padding: 8px 10px 6px;
  color: var(--text-3);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.mic-menu button {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  width: 100%;
  padding: 10px;
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}

.mic-menu button:hover {
  background: var(--surface-2);
}

.mic-menu button svg {
  flex: none;
  margin-top: 1px;
  color: var(--accent-text);
}

.mic-menu strong {
  display: block;
  font-size: 13px;
  font-weight: 600;
}

.mic-menu small {
  display: block;
  margin-top: 2px;
  color: var(--text-3);
  font-size: 12px;
}

.shazam-btn.listening {
  background: rgba(240, 86, 107, 0.16);
  color: var(--danger);
  animation: listen 1.2s ease-in-out infinite;
}

.shazam-btn.busy {
  color: var(--accent-text);
}

@keyframes listen {
  0%,
  100% {
    box-shadow: 0 0 0 0 rgba(240, 86, 107, 0.45);
  }

  50% {
    box-shadow: 0 0 0 8px rgba(240, 86, 107, 0);
  }
}

.win-controls {
  display: flex;
  align-self: flex-start;
  height: 36px;
  margin-left: 6px;
  -webkit-app-region: no-drag;
}

.win-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  border: none;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  transition:
    background 0.15s ease,
    color 0.15s ease;
}

.win-btn:hover {
  background: var(--surface-2);
  color: var(--text);
}

.win-btn.close:hover {
  background: #e81123;
  color: #fff;
}

.sources {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 24px 12px;
  overflow-x: auto;
  scrollbar-width: none;
}

.sources::-webkit-scrollbar {
  display: none;
}

.modes {
  display: flex;
  flex: none;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
}

.mode {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 14px 0 11px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--text-2);
  font: 600 13px/1 var(--font-sans);
  cursor: pointer;
  transition:
    background 0.15s ease,
    color 0.15s ease;
}

.mode:hover {
  color: var(--text);
}

.mode.active {
  background: var(--accent);
  color: var(--on-accent);
  box-shadow: 0 4px 14px rgba(var(--accent-rgb), 0.35);
}

.sources-sep {
  flex: none;
  width: 1px;
  height: 20px;
  margin: 0 6px;
  background: var(--border-strong);
}

.sources-label {
  flex: none;
  margin-right: 4px;
  color: var(--text-3);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.chip {
  flex: none;
  height: 30px;
  padding: 0 14px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: transparent;
  color: var(--text-2);
  font: 500 13px/1 var(--font-sans);
  cursor: pointer;
  transition:
    background 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}

.chip:hover {
  border-color: var(--border-strong);
  background: var(--surface);
  color: var(--text);
}

.chip.active {
  border-color: rgba(var(--accent-rgb), 0.55);
  background: var(--accent-soft);
  color: var(--accent-text);
}
</style>

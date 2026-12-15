<script setup>
import { onMounted, ref } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import {
  mdiClose,
  mdiFileMusicOutline,
  mdiInstagram,
  mdiLink,
  mdiLoading,
  mdiMagnify,
  mdiMusicNote,
  mdiMusicNoteOff
} from '@mdi/js'

const emit = defineEmits(['close', 'search'])

const stage = ref('input') // 'input' | 'working' | 'done' | 'error'
const link = ref('')
const track = ref(null)
const error = ref('')
const inputEl = ref(null)
const fileEl = ref(null)
const fileName = ref('')
const dragging = ref(false)
const needsLogin = ref(false) // Instagram showed the reel only to logged-in people
const igLoggedIn = ref(false)
const loggingIn = ref(false)

// whatever the source, the work and the outcome are the same
async function run(task) {
  stage.value = 'working'
  error.value = ''
  try {
    track.value = await task()
    stage.value = 'done'
  } catch (e) {
    // Electron adds "Error invoking remote method ..." in front of the real message
    error.value = String(e?.message || e).replace(
      /^Error invoking remote method '[^']+':\s*(Error:\s*)?/,
      ''
    )
    needsLogin.value = error.value === 'INSTAGRAM_LOGIN'
    if (needsLogin.value) {
      error.value =
        'Instagram показывает это видео только тем, кто вошёл в аккаунт. Войди один раз — дальше ссылки будут открываться сами.'
    }
    stage.value = 'error'
  }
}

function recognize() {
  const found = link.value.match(/https?:\/\/[^\s"'<>]+/i)?.[0]
  if (!found) {
    error.value = 'Вставь ссылку на видео (YouTube, TikTok, Instagram, VK, Rutube…)'
    stage.value = 'error'
    return
  }
  fileName.value = ''
  run(() => window.api.shazamLink(found))
}

// the user's own Instagram login in an app window; then the same link again
async function loginInstagram() {
  loggingIn.value = true
  try {
    igLoggedIn.value = await window.api.instagramLogin()
  } finally {
    loggingIn.value = false
  }
  if (igLoggedIn.value && needsLogin.value) recognize()
}

async function logoutInstagram() {
  await window.api.instagramLogout()
  igLoggedIn.value = false
}

function fromFile(file) {
  if (!file) return
  const path = window.api.filePath(file)
  if (!path) {
    error.value = 'Не удалось прочитать файл: выбери его с диска'
    stage.value = 'error'
    return
  }
  fileName.value = file.name
  run(() => window.api.shazamFile(path))
}

function onFilePicked(e) {
  fromFile(e.target.files?.[0])
  e.target.value = ''
}

function onDrop(e) {
  dragging.value = false
  fromFile(e.dataTransfer?.files?.[0])
}

function again() {
  stage.value = 'input'
  track.value = null
  setTimeout(() => inputEl.value?.focus())
}

const fmtAt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

onMounted(async () => {
  inputEl.value?.focus()
  igLoggedIn.value = await window.api.instagramStatus()
})
</script>

<template>
  <div class="backdrop" @click.self="emit('close')">
    <div
      class="sheet"
      :class="{ dragging }"
      @dragover.prevent="dragging = true"
      @dragleave.prevent="dragging = false"
      @drop.prevent="onDrop"
    >
      <header>
        <div>
          <h2>Какая это песня?</h2>
          <p class="sub">По ссылке на видео или из аудио- и видеофайла</p>
        </div>
        <button class="icon-btn" title="Закрыть" @click="emit('close')">
          <svg-icon type="mdi" width="20" height="20" :path="mdiClose" />
        </button>
      </header>

      <template v-if="stage === 'input'">
        <div class="link-box">
          <svg-icon type="mdi" width="20" height="20" :path="mdiLink" />
          <input
            ref="inputEl"
            v-model="link"
            spellcheck="false"
            placeholder="https://www.tiktok.com/@…/video/…"
            @keyup.enter="recognize"
          />
          <button class="btn primary" @click="recognize">
            <svg-icon type="mdi" width="18" height="18" :path="mdiMusicNote" /> Узнать
          </button>
        </div>
        <p class="tip">
          Вставить ссылку: <kbd>Ctrl</kbd> + <kbd>V</kbd>
          <span class="ig">
            <svg-icon type="mdi" width="14" height="14" :path="mdiInstagram" />
            <template v-if="igLoggedIn">
              Instagram: вход выполнен ·
              <a href="#" @click.prevent="logoutInstagram">выйти</a>
            </template>
            <a v-else href="#" @click.prevent="loginInstagram">Войти в Instagram</a>
          </span>
        </p>

        <button class="file-choice" @click="fileEl.click()">
          <svg-icon type="mdi" width="26" height="26" :path="mdiFileMusicOutline" />
          <span>
            <strong>Из файла</strong>
            <small>Песня, запись или видео с компьютера. Можно перетащить сюда</small>
          </span>
        </button>
        <input ref="fileEl" type="file" accept="audio/*,video/*" hidden @change="onFilePicked" />
      </template>

      <div v-else-if="stage === 'working'" class="center">
        <svg-icon type="mdi" class="spin" width="30" height="30" :path="mdiLoading" />
        <span>{{ fileName ? `Слушаю «${fileName}»…` : 'Слушаю звук из видео…' }}</span>
        <small>Обычно это занимает до минуты</small>
      </div>

      <div v-else-if="stage === 'error'" class="center error">
        <svg-icon type="mdi" width="30" height="30" :path="mdiMusicNoteOff" />
        <span>Не получилось</span>
        <small>{{ error }}</small>
        <div class="actions">
          <button
            v-if="needsLogin"
            class="btn primary"
            :disabled="loggingIn"
            @click="loginInstagram"
          >
            <svg-icon type="mdi" width="18" height="18" :path="mdiInstagram" />
            {{ loggingIn ? 'Жду входа…' : 'Войти в Instagram' }}
          </button>
          <button class="btn" @click="again">Попробовать ещё</button>
        </div>
      </div>

      <template v-else-if="stage === 'done'">
        <div v-if="track" class="track">
          <img v-if="track.cover" class="cover" :src="track.cover" alt="" />
          <div v-else class="cover empty">
            <svg-icon type="mdi" width="36" height="36" :path="mdiMusicNote" />
          </div>
          <div class="info">
            <h3>{{ track.title }}</h3>
            <p class="artist">{{ track.artist }}</p>
            <p class="at">Звучит на {{ fmtAt(track.at) }}</p>
          </div>
        </div>
        <div v-else class="center">
          <svg-icon type="mdi" width="30" height="30" :path="mdiMusicNoteOff" />
          <span>Песню не узнал</span>
          <small>Возможно, в видео нет музыки или она звучит тихо под голосом.</small>
        </div>

        <div class="actions">
          <button
            v-if="track"
            class="btn primary"
            @click="emit('search', [track.artist, track.title].filter(Boolean).join(' '))"
          >
            <svg-icon type="mdi" width="18" height="18" :path="mdiMagnify" />
            Найти видео песни
          </button>
          <button class="btn" @click="again">Другая ссылка</button>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 2200;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(5, 6, 9, 0.6);
  backdrop-filter: blur(8px);
  animation: fade 0.18s ease;
}

@keyframes fade {
  from {
    opacity: 0;
  }
}

.sheet {
  width: min(560px, 94vw);
  padding: 24px 26px 26px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-xl);
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  color: var(--text);
  animation: rise 0.28s var(--ease);
}

@keyframes rise {
  from {
    opacity: 0;
    transform: translateY(14px) scale(0.98);
  }
}

header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 18px;
}

h2 {
  font-size: 20px;
  font-weight: 650;
  letter-spacing: -0.02em;
}

.sub {
  margin-top: 2px;
  color: var(--text-3);
  font-size: 13px;
}

.sheet.dragging {
  border-color: var(--accent);
  box-shadow: 0 0 0 4px rgba(var(--accent-rgb), 0.2);
}

.file-choice {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  margin-top: 16px;
  padding: 16px;
  border: 1px dashed var(--border-strong);
  border-radius: var(--r-md);
  background: var(--surface-2);
  color: var(--text);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease;
}

.file-choice:hover {
  border-color: rgba(var(--accent-rgb), 0.6);
}

.file-choice svg {
  flex: none;
  color: var(--accent-text);
}

.file-choice strong {
  display: block;
  font-size: 14px;
  font-weight: 600;
}

.file-choice small {
  display: block;
  margin-top: 2px;
  color: var(--text-3);
  font-size: 12px;
}

.link-box {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 6px 6px 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-md);
  background: var(--bg);
  color: var(--text-3);
}

.link-box:focus-within {
  border-color: rgba(var(--accent-rgb), 0.75);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.16);
}

.link-box input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font: 400 14px/1 var(--font-sans);
}

.tip {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 12px;
  color: var(--text-3);
  font-size: 12px;
}

.tip .ig {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: auto;
}

.tip a {
  color: var(--accent-text);
  text-decoration: none;
}

.tip a:hover {
  text-decoration: underline;
}

.center {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 24px 0 10px;
  color: var(--text-2);
  font-size: 14px;
  text-align: center;
}

.center small {
  max-width: 420px;
  color: var(--text-3);
  font-size: 12px;
}

.center .spin {
  color: var(--accent);
}

.center.error > svg {
  color: var(--danger);
}

.track {
  display: flex;
  align-items: center;
  gap: 18px;
}

.cover {
  flex: none;
  width: 120px;
  height: 120px;
  border-radius: var(--r-md);
  object-fit: cover;
  box-shadow: var(--shadow-card);
}

.cover.empty {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--accent-soft);
  color: var(--accent-text);
}

.info h3 {
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.2;
}

.artist {
  margin-top: 4px;
  color: var(--text-2);
  font-size: 15px;
}

.at {
  margin-top: 10px;
  color: var(--text-3);
  font-size: 12px;
}

.actions {
  display: flex;
  gap: 10px;
  margin-top: 20px;
}
</style>

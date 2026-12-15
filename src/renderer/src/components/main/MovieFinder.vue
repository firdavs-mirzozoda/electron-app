<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import {
  mdiClose,
  mdiFileUploadOutline,
  mdiLink,
  mdiLoading,
  mdiMagnify,
  mdiMovieSearchOutline,
  mdiTelevisionPlay
} from '@mdi/js'
import { bytesToUrl, framesOfFile } from '../../lib/frames'

const props = defineProps({
  // () => Promise<ArrayBuffer>: a frame of what the player shows now (null: nothing is playing)
  grabFrame: { type: Function, default: null },
  // a TV channel is playing (only changes the wording)
  live: Boolean,
  // take the frame of the player right away (opened from the player's button)
  auto: Boolean
})
const emit = defineEmits(['close', 'search'])

const stage = ref('input') // 'input' | 'working' | 'done' | 'error'
const link = ref('')
const preview = ref('')
const result = ref(null)
const error = ref('')
const note = ref('')
const dragging = ref(false)
const fileEl = ref(null)

let objectUrl = ''
const setPreview = (url, isObject = false) => {
  if (objectUrl) URL.revokeObjectURL(objectUrl)
  objectUrl = isObject ? url : ''
  preview.value = url
}

// one task at a time; whatever it gives is the result, a thrown error is shown as is
async function run(text, task) {
  stage.value = 'working'
  note.value = text
  error.value = ''
  try {
    const r = await task()
    result.value = r
    if (r.preview) setPreview(r.preview)
    stage.value = 'done'
  } catch (e) {
    // Electron adds "Error invoking remote method ..." in front of the real message
    error.value = String(e?.message || e).replace(
      /^Error invoking remote method '[^']+':\s*(Error:\s*)?/,
      ''
    )
    stage.value = 'error'
  }
}

function fromLink() {
  const found = link.value.match(/https?:\/\/[^\s"'<>]+/i)?.[0]
  if (!found) {
    error.value = 'Вставь ссылку на видео (YouTube, VK, Rutube, TikTok, Instagram…)'
    stage.value = 'error'
    return
  }
  setPreview('')
  run('Беру кадры из видео по ссылке и ищу фильм…', () => window.api.movieFind({ link: found }))
}

async function fromFile(file) {
  if (!file) return
  setPreview('')
  run('Беру кадры из файла и ищу фильм…', async () => {
    const frames = await framesOfFile(file)
    setPreview(bytesToUrl(frames[0]), true)
    return window.api.movieFind({ frames })
  })
}

function fromPlayer() {
  if (!props.grabFrame) return
  setPreview('')
  run(
    props.live ? 'Беру кадр с эфира и ищу фильм…' : 'Беру кадр из плеера и ищу фильм…',
    async () => {
      const frame = await props.grabFrame()
      setPreview(bytesToUrl(frame), true)
      return window.api.movieFind({ frames: [frame] })
    }
  )
}

function onFilePicked(e) {
  fromFile(e.target.files?.[0])
  e.target.value = ''
}

function onDrop(e) {
  dragging.value = false
  const file = e.dataTransfer?.files?.[0]
  if (file) fromFile(file)
}

// a picture copied to the clipboard (a screenshot) works with Ctrl+V
function onPaste(e) {
  const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'))
  if (item) {
    e.preventDefault()
    fromFile(item.getAsFile())
  }
}

const again = () => {
  stage.value = 'input'
  result.value = null
  setPreview('')
}

onMounted(() => {
  window.addEventListener('paste', onPaste)
  if (props.auto && props.grabFrame) fromPlayer()
})
onBeforeUnmount(() => {
  window.removeEventListener('paste', onPaste)
  if (objectUrl) URL.revokeObjectURL(objectUrl)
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
          <h2>Какой это фильм?</h2>
          <p class="sub">Найду по кадру: из плеера или ТВ-эфира, по ссылке или из файла</p>
        </div>
        <button class="icon-btn" title="Закрыть" @click="emit('close')">
          <svg-icon type="mdi" width="20" height="20" :path="mdiClose" />
        </button>
      </header>

      <img v-if="preview && stage !== 'input'" class="preview" :src="preview" alt="" />

      <!-- how to give a frame -->
      <template v-if="stage === 'input'">
        <div class="link-box">
          <svg-icon type="mdi" width="20" height="20" :path="mdiLink" />
          <input
            v-model="link"
            spellcheck="false"
            placeholder="Ссылка: https://www.instagram.com/reel/…"
            @keyup.enter="fromLink"
          />
          <button class="btn primary" @click="fromLink">
            <svg-icon type="mdi" width="18" height="18" :path="mdiMagnify" /> Найти
          </button>
        </div>

        <div class="choices">
          <button class="choice" :disabled="!grabFrame" @click="fromPlayer">
            <svg-icon type="mdi" width="26" height="26" :path="mdiTelevisionPlay" />
            <strong>{{ live ? 'Кадр с ТВ-эфира' : 'Кадр из плеера' }}</strong>
            <span>{{
              grabFrame ? 'То, что на экране сейчас' : 'Сначала включи видео или канал'
            }}</span>
          </button>
          <button class="choice" @click="fileEl.click()">
            <svg-icon type="mdi" width="26" height="26" :path="mdiFileUploadOutline" />
            <strong>Картинка или видео</strong>
            <span>Выбери файл или перетащи его сюда</span>
          </button>
        </div>
        <p class="tip">
          Скриншот из буфера обмена вставляется через <kbd>Ctrl</kbd> + <kbd>V</kbd>
        </p>
        <input ref="fileEl" type="file" accept="image/*,video/*" hidden @change="onFilePicked" />
      </template>

      <div v-else-if="stage === 'working'" class="center">
        <svg-icon type="mdi" class="spin" width="30" height="30" :path="mdiLoading" />
        <span>{{ note }}</span>
        <small>Это может занять до минуты</small>
      </div>

      <div v-else-if="stage === 'error'" class="center error">
        <svg-icon type="mdi" width="30" height="30" :path="mdiMovieSearchOutline" />
        <span>Не получилось</span>
        <small>{{ error }}</small>
        <button class="btn" @click="again">Попробовать ещё</button>
      </div>

      <template v-else-if="stage === 'done' && result">
        <div v-if="result.card" class="card">
          <h3>{{ result.card.title }}</h3>
          <p v-if="result.card.subtitle" class="sub">{{ result.card.subtitle }}</p>
          <p v-if="result.card.description" class="desc">{{ result.card.description }}</p>
        </div>
        <div v-else class="card">
          <h3>Точно не нашёл</h3>
          <p class="sub">
            {{
              result.tags.length
                ? 'Яндекс считает, что на кадре:'
                : 'Попробуй другой кадр: лучше, где видно лица или название.'
            }}
          </p>
        </div>

        <div v-if="result.tags.length" class="tags">
          <button
            v-for="t in result.tags.slice(0, 8)"
            :key="t"
            class="tag"
            @click="emit('search', t)"
          >
            {{ t }}
          </button>
        </div>

        <div class="actions">
          <button v-if="result.card" class="btn primary" @click="emit('search', result.query)">
            <svg-icon type="mdi" width="18" height="18" :path="mdiMagnify" />
            Искать «{{ result.query }}»
          </button>
          <button class="btn" @click="again">Другой кадр</button>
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
  width: min(640px, 94vw);
  max-height: 90vh;
  padding: 24px 26px 26px;
  overflow: auto;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-xl);
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  color: var(--text);
  animation: rise 0.28s var(--ease);
  transition: border-color 0.15s ease;
}

.sheet.dragging {
  border-color: var(--accent);
  box-shadow: 0 0 0 4px rgba(var(--accent-rgb), 0.2);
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

.preview {
  display: block;
  width: 100%;
  max-height: 260px;
  margin-bottom: 16px;
  border-radius: var(--r-md);
  background: var(--surface-2);
  object-fit: contain;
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

.choices {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-top: 14px;
}

.choice {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface-2);
  color: var(--text);
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    transform 0.2s var(--ease);
}

.choice svg {
  margin-bottom: 6px;
  color: var(--accent-text);
}

.choice strong {
  font-size: 14px;
  font-weight: 600;
}

.choice span {
  color: var(--text-3);
  font-size: 12px;
}

.choice:hover:not(:disabled) {
  border-color: rgba(var(--accent-rgb), 0.55);
  transform: translateY(-2px);
}

.choice:disabled {
  opacity: 0.5;
  cursor: default;
}

.tip {
  margin-top: 14px;
  color: var(--text-3);
  font-size: 12px;
}

.center {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 28px 0 14px;
  color: var(--text-2);
  font-size: 14px;
  text-align: center;
}

.center small {
  max-width: 440px;
  color: var(--text-3);
  font-size: 12px;
}

.center .spin {
  color: var(--accent);
}

.center.error svg {
  color: var(--danger);
}

.card h3 {
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.desc {
  margin-top: 10px;
  color: var(--text-2);
  font-size: 14px;
  line-height: 1.6;
}

.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 14px;
}

.tag {
  height: 30px;
  padding: 0 14px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: transparent;
  color: var(--text-2);
  font: 500 13px/1 var(--font-sans);
  cursor: pointer;
}

.tag:hover {
  border-color: rgba(var(--accent-rgb), 0.55);
  background: var(--accent-soft);
  color: var(--accent-text);
}

.actions {
  display: flex;
  gap: 10px;
  margin-top: 20px;
}
</style>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import { mdiClose, mdiPencil, mdiPlus, mdiTrashCan } from '@mdi/js'
import { useSites } from '../../composables/useSites'
import { useTv } from '../../composables/useTv'
import { blankSite, validateSite } from '../../lib/sites'

const props = defineProps({
  // runs a search with an unsaved site config: (site) => Promise<results>
  testSearch: { type: Function, required: true }
})
const emit = defineEmits(['close'])

const { sites, isBuiltin, canRemoveSite, saveSite, removeSite } = useSites()
const tv = useTv()

// "Связь с телефоном": the phone app pairs by the QR code and works as a remote over
// the internet; the phone's camera opens the same remote as a page on the home network
const phone = ref(null) // { url, qr, code, online } while it is on
const phoneBusy = ref(false)
const phoneError = ref('')
const copied = ref(false)
const errText = (e) =>
  String(e?.message || e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
async function phoneAction(fn) {
  phoneError.value = ''
  phoneBusy.value = true
  try {
    await fn()
  } catch (e) {
    phoneError.value = errText(e)
  } finally {
    phoneBusy.value = false
  }
}
const togglePhone = () =>
  phoneAction(async () => {
    if (phone.value) {
      await window.api.remoteStop()
      phone.value = null
    } else {
      phone.value = await window.api.remoteStart()
    }
  })
const resetPhone = () =>
  phoneAction(async () => {
    phone.value = await window.api.remoteReset()
  })
function copyCode() {
  navigator.clipboard.writeText(phone.value.code)
  copied.value = true
  setTimeout(() => (copied.value = false), 1500)
}
// it stays on across restarts: show it as it is; the online mark refreshes while open
let statusTimer = 0
onMounted(async () => {
  phone.value = await window.api.remoteStatus().catch(() => null)
  statusTimer = setInterval(async () => {
    if (!phone.value) return
    const s = await window.api.remoteStatus().catch(() => null)
    if (s && phone.value) phone.value.online = s.online
  }, 3000)
})
onBeforeUnmount(() => clearInterval(statusTimer))

// M3U playlists of the user's own for the TV section
const plUrl = ref('')
const plName = ref('')
const plError = ref('')

function addPlaylist() {
  plError.value = tv.addPlaylist(plUrl.value, plName.value)
  if (!plError.value) {
    plUrl.value = ''
    plName.value = ''
  }
}

const editing = ref(null)
const testing = ref(false)
const testResult = ref(null)

function openAddSite() {
  editing.value = blankSite()
  testResult.value = null
}

function openEditSite(site) {
  // Merge onto a blank so every form field is defined even for old configs.
  const base = blankSite()
  const src = JSON.parse(JSON.stringify(site))
  editing.value = {
    ...base,
    ...src,
    search: {
      ...base.search,
      ...src.search,
      map: { ...base.search.map, ...(src.search && src.search.map) }
    },
    scrape: { ...base.scrape, ...src.scrape }
  }
  testResult.value = null
}

function cancelEdit() {
  editing.value = null
  testResult.value = null
}

function close() {
  cancelEdit()
  emit('close')
}

function submit() {
  const error = validateSite(editing.value)
  if (error) {
    alert(error)
    return
  }
  saveSite(editing.value)
  cancelEdit()
}

function deleteSite(site) {
  if (!canRemoveSite(site)) return
  const question = isBuiltin(site)
    ? 'Сбросить «' + site.name + '» к настройкам по умолчанию?'
    : 'Удалить «' + site.name + '»?'
  if (confirm(question)) removeSite(site)
}

async function testSite() {
  testing.value = true
  testResult.value = null
  try {
    const res = await props.testSearch(editing.value)
    testResult.value = { count: res.length, sample: res.slice(0, 3) }
  } catch (err) {
    testResult.value = { error: String(err?.message || err) }
  } finally {
    testing.value = false
  }
}
</script>

<template>
  <div class="modal-backdrop" @click.self="close">
    <div class="modal">
      <header>
        <div>
          <h2>{{ editing ? editing.name || 'Новый источник' : 'Источники' }}</h2>
          <p class="sub">
            {{ editing ? 'Как искать и разбирать результаты' : 'Сайты, в которых ищет плеер' }}
          </p>
        </div>
        <button class="icon-btn" title="Закрыть" @click="close">
          <svg-icon type="mdi" width="20" height="20" :path="mdiClose" />
        </button>
      </header>

      <template v-if="!editing">
        <ul class="site-list">
          <li v-for="s in sites" :key="s.id">
            <span class="avatar">{{ (s.name || '?').charAt(0).toUpperCase() }}</span>
            <span class="site-name">
              {{ s.name }} <em v-if="isBuiltin(s)" class="badge">встроенный</em>
            </span>
            <span class="site-url">{{ s.homeUrl }}</span>
            <button class="icon-btn" title="Изменить" @click="openEditSite(s)">
              <svg-icon type="mdi" width="18" height="18" :path="mdiPencil" />
            </button>
            <button
              class="icon-btn"
              :title="isBuiltin(s) ? 'Сбросить' : 'Удалить'"
              :disabled="!canRemoveSite(s)"
              @click="deleteSite(s)"
            >
              <svg-icon type="mdi" width="18" height="18" :path="mdiTrashCan" />
            </button>
          </li>
        </ul>
        <button class="btn primary" @click="openAddSite">
          <svg-icon type="mdi" width="18" height="18" :path="mdiPlus" /> Добавить сайт
        </button>
        <div class="phone">
          <div class="pl-head">
            <strong>Связь с телефоном</strong>
            <span>
              Телефон становится пультом — через интернет, откуда угодно (мобильный интернет, другой
              Wi-Fi): что играет, пауза, перемотка, громкость, выбрать видео из списков компьютера
              или найти новое, досмотреть на телефоне. Связь зашифрована: без этого QR-кода никто не
              подключится.
            </span>
          </div>
          <div v-if="phone" class="phone-on">
            <img :src="phone.qr" alt="QR-код" />
            <div>
              <p class="phone-status" :class="{ on: phone.online }">
                <i></i>{{ phone.online ? 'Связь через интернет есть' : 'Подключаюсь к интернету…' }}
              </p>
              <p>
                В приложении на телефоне: кнопка с ноутбуком → <b>«Сканировать QR-код»</b>. Или
                вставь код связи:
              </p>
              <code class="phone-code" :title="phone.code" @click="copyCode">{{
                copied ? 'Скопировано' : phone.code
              }}</code>
              <p v-if="phone.url" class="phone-hint">
                Без приложения: обычная камера телефона откроет пульт в браузере (только в той же
                Wi-Fi сети, адрес {{ phone.url.replace(/\?.*$/, '') }}).
              </p>
            </div>
          </div>
          <button
            v-if="phone"
            class="btn"
            :disabled="phoneBusy"
            title="Старые подключения перестанут работать"
            @click="resetPhone"
          >
            Новый код
          </button>
          <button
            class="btn"
            :class="{ primary: !phone }"
            :disabled="phoneBusy"
            @click="togglePhone"
          >
            {{ phone ? 'Выключить' : 'Включить' }}
          </button>
          <p v-if="phoneError" class="pl-error">{{ phoneError }}</p>
        </div>

        <div class="playlists">
          <div class="pl-head">
            <strong>Свои плейлисты ТВ</strong>
            <span
              >Ссылка на M3U-файл (например, от твоего IPTV-провайдера). Каналы появятся в разделе
              «ТВ».</span
            >
          </div>
          <ul v-if="tv.playlists.value.length" class="pl-list">
            <li v-for="p in tv.playlists.value" :key="p.id">
              <span class="pl-name">{{ p.name }}</span>
              <span class="pl-url">{{ p.url }}</span>
              <button class="icon-btn" title="Удалить" @click="tv.removePlaylist(p.id)">
                <svg-icon type="mdi" width="18" height="18" :path="mdiTrashCan" />
              </button>
            </li>
          </ul>
          <form class="pl-form" @submit.prevent="addPlaylist">
            <input
              v-model="plName"
              class="pl-input narrow"
              placeholder="Название (необязательно)"
            />
            <input v-model="plUrl" class="pl-input" placeholder="https://…/playlist.m3u" />
            <button type="submit" class="btn primary">Добавить</button>
          </form>
          <p v-if="plError" class="pl-error">{{ plError }}</p>
        </div>
        <p class="hint">
          Совет: для Rutube/VK классы вида <code>wdp-card-…-a1b2</code> меняются — используй
          <code>[class*="card-poster"]</code> вместо точного класса.
        </p>
      </template>

      <form v-else class="site-form" @submit.prevent="submit">
        <label>Название <input v-model="editing.name" placeholder="Rutube" required /></label>
        <label>
          URL сайта <input v-model="editing.homeUrl" placeholder="https://rutube.ru" required />
        </label>

        <p v-if="editing.search.mode === 'vk'" class="hint compact">
          VK ищется без ключа, так же как на самом сайте vk.com: настраивать поиск не нужно.
        </p>
        <template v-else>
          <fieldset>
            <legend>Поиск</legend>
            <label class="row">
              <span>Способ</span>
              <select v-model="editing.search.mode">
                <option value="api">JSON API (надёжнее)</option>
                <option value="url">по URL страницы</option>
                <option value="form">через поле ввода</option>
              </select>
            </label>
            <label v-if="editing.search.mode === 'url'">
              URL поиска (с <code>{q}</code>)
              <input
                v-model="editing.search.urlTemplate"
                placeholder="https://site.com/search?q={q}"
              />
            </label>
            <template v-else-if="editing.search.mode === 'form'">
              <label>
                Селектор поля ввода
                <input v-model="editing.search.inputSelector" placeholder='input[name="search"]' />
              </label>
              <label>
                Селектор кнопки поиска (необязательно)
                <input
                  v-model="editing.search.submitSelector"
                  placeholder='button[type="submit"]'
                />
              </label>
            </template>
          </fieldset>

          <fieldset v-if="editing.search.mode === 'api'">
            <legend>Поля ответа API</legend>
            <label>
              URL API (с <code>{q}</code>, ключ — <code>{token}</code>)
              <input
                v-model="editing.search.apiUrl"
                placeholder="https://rutube.ru/api/search/video/?query={q}&format=json"
              />
            </label>
            <label v-if="editing.search.apiUrl.includes('{token}')">
              Токен доступа
              <input v-model="editing.token" type="password" placeholder="access_token" />
            </label>
            <label>
              Путь к массиву результатов
              <input v-model="editing.search.resultsPath" placeholder="results  (или data.items)" />
            </label>
            <label class="row">
              <span>id (поле-ссылка)</span>
              <input v-model="editing.search.map.id" placeholder="video_url" />
            </label>
            <label class="row">
              <span>id-шаблон</span>
              <input
                v-model="editing.search.map.idTemplate"
                placeholder="https://site/video{owner_id}_{id}"
              />
            </label>
            <label class="row">
              <span>заголовок</span>
              <input v-model="editing.search.map.title" placeholder="title" />
            </label>
            <label class="row">
              <span>превью</span>
              <input
                v-model="editing.search.map.img"
                placeholder="thumbnail_url  (или image.0.url)"
              />
            </label>
            <label class="row">
              <span>длительность</span>
              <input v-model="editing.search.map.duration" placeholder="duration (сек)" />
            </label>
            <p class="hint compact">Заполни либо «id», либо «id-шаблон» ({поля} из ответа API).</p>
          </fieldset>

          <fieldset v-else>
            <legend>Разбор результатов (DOM)</legend>
            <label>
              Селектор карточки
              <input v-model="editing.scrape.cardSelector" placeholder='[class*="video-card"]' />
            </label>
            <label class="row">
              <span>Ссылка</span>
              <input v-model="editing.scrape.linkSelector" placeholder="a" />
              <input v-model="editing.scrape.linkAttr" class="narrow" placeholder="href" />
            </label>
            <label>
              Селектор заголовка
              <input v-model="editing.scrape.titleSelector" placeholder='[class*="title"]' />
            </label>
            <label class="row">
              <span>Превью</span>
              <input v-model="editing.scrape.thumbSelector" placeholder="img" />
              <input v-model="editing.scrape.thumbAttr" class="narrow" placeholder="src" />
            </label>
            <label>
              Селектор длительности
              <input v-model="editing.scrape.durationSelector" placeholder='[class*="time"]' />
            </label>
            <label class="row">
              <span>Мин. результатов</span>
              <input
                v-model.number="editing.scrape.minResults"
                class="narrow"
                type="number"
                min="1"
                max="40"
              />
              <label class="chk">
                <input v-model="editing.scrape.scrollToLoad" type="checkbox" /> подгружать скроллом
              </label>
            </label>
          </fieldset>
        </template>

        <label>
          Формат yt-dlp (необязательно)
          <input
            v-model="editing.ytdlpFormat"
            placeholder="напр. b[vcodec!=none][acodec!=none]/b — если поток не играет"
          />
        </label>

        <div v-if="testResult" class="test-box">
          <span v-if="testResult.error" class="err">Ошибка: {{ testResult.error }}</span>
          <template v-else>
            <strong>Найдено: {{ testResult.count }}</strong>
            <div class="test-sample">
              <div v-for="(r, i) in testResult.sample" :key="i">
                <img :src="r.img" />
                <span>{{ r.title || '(без заголовка)' }}</span>
              </div>
            </div>
          </template>
        </div>

        <div class="form-actions">
          <button type="button" class="btn" :disabled="testing" @click="testSite">
            {{ testing ? 'Тест…' : 'Тест' }}
          </button>
          <span class="spacer"></span>
          <button type="button" class="btn" @click="cancelEdit">Отмена</button>
          <button type="submit" class="btn primary">Сохранить</button>
        </div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2000;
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

.modal {
  width: min(700px, 94vw);
  max-height: 88vh;
  padding: 24px 26px 26px;
  overflow: auto;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-xl);
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  color: var(--text);
  animation: modal-in 0.28s var(--ease);
}

@keyframes modal-in {
  from {
    opacity: 0;
    transform: translateY(14px) scale(0.98);
  }
}

.modal header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 20px;
}

.modal h2 {
  font-size: 20px;
  font-weight: 650;
  letter-spacing: -0.02em;
}

.sub {
  margin-top: 2px;
  color: var(--text-3);
  font-size: 13px;
}

.site-list {
  margin: 0 0 16px;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
}

.site-list li {
  display: grid;
  grid-template-columns: 40px 1fr auto auto;
  grid-template-areas: 'avatar name edit del' 'avatar url edit del';
  column-gap: 12px;
  align-items: center;
  padding: 11px 12px;
  border-bottom: 1px solid var(--border);
  transition: background 0.15s ease;
}

.site-list li:last-child {
  border-bottom: none;
}

.site-list li:hover {
  background: var(--surface-2);
}

.avatar {
  grid-area: avatar;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: 11px;
  background: var(--accent-soft);
  color: var(--accent-text);
  font-size: 16px;
  font-weight: 700;
}

.site-list .site-name {
  grid-area: name;
  font-size: 14px;
  font-weight: 600;
}

.badge {
  margin-left: 6px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--surface-3);
  color: var(--text-2);
  font-size: 10px;
  font-style: normal;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.site-list .site-url {
  grid-area: url;
  overflow: hidden;
  color: var(--text-3);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.phone {
  margin-top: 18px;
  padding: 14px 16px 16px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface-2);
}

.phone-on {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-bottom: 12px;
}

.phone-on img {
  flex: none;
  width: 150px;
  height: 150px;
  border-radius: 10px;
  background: #fff;
}

.phone-on p {
  color: var(--text-2);
  font-size: 13px;
}

.phone-on code {
  display: block;
  margin: 8px 0;
  font-size: 12px;
  word-break: break-all;
}

.phone-status {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 6px;
  color: var(--text-2);
  font-weight: 600;
}

.phone-status i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #e0a03f;
}

.phone-status.on i {
  background: #3fbf6f;
  box-shadow: 0 0 8px #3fbf6f;
}

.phone-code {
  cursor: pointer;
  padding: 6px 8px;
  border-radius: 8px;
  background: var(--surface-3, rgba(255, 255, 255, 0.06));
}

.phone-hint {
  color: var(--text-3) !important;
  font-size: 12px !important;
}

.playlists {
  margin-top: 18px;
  padding: 14px 16px 16px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface-2);
}

.pl-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-bottom: 12px;
}

.pl-head strong {
  font-size: 14px;
  font-weight: 600;
}

.pl-head span {
  color: var(--text-3);
  font-size: 12px;
}

.pl-list {
  margin: 0 0 12px;
  padding: 0;
}

.pl-list li {
  display: grid;
  grid-template-columns: auto 1fr auto;
  gap: 12px;
  align-items: center;
  padding: 6px 0;
  border-bottom: 1px solid var(--border);
}

.pl-name {
  font-size: 13px;
  font-weight: 600;
}

.pl-url {
  overflow: hidden;
  color: var(--text-3);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pl-form {
  display: flex;
  gap: 8px;
}

.pl-input {
  flex: 1;
  min-width: 0;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-sm);
  outline: none;
  background: var(--surface);
  color: var(--text);
  font: 400 13px/1 var(--font-sans);
}

.pl-input.narrow {
  flex: none;
  width: 190px;
}

.pl-input:focus {
  border-color: rgba(var(--accent-rgb), 0.75);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.16);
}

.pl-error {
  margin-top: 8px;
  color: var(--danger);
  font-size: 12px;
}

.hint {
  margin-top: 16px;
  color: var(--text-3);
  font-size: 12px;
  line-height: 1.6;
}

.hint.compact {
  margin: 2px 0 0;
}

.site-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.site-form label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 500;
}

.site-form input,
.site-form select {
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-sm);
  outline: none;
  background: var(--bg);
  color: var(--text);
  font: 400 13px/1 var(--font-sans);
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}

.site-form input::placeholder {
  color: var(--text-3);
}

.site-form input:focus,
.site-form select:focus {
  border-color: rgba(var(--accent-rgb), 0.75);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.16);
}

.site-form fieldset {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px 16px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface-2);
}

.site-form fieldset input,
.site-form fieldset select {
  background: var(--surface);
}

.site-form legend {
  padding: 0 8px;
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.site-form label.row {
  flex-direction: row;
  align-items: center;
  gap: 10px;
}

.site-form label.row > span {
  min-width: 120px;
}

.site-form label.row input,
.site-form label.row select {
  flex: 1;
}

.site-form label.row input.narrow {
  flex: none;
  max-width: 96px;
}

.site-form label.chk {
  flex-direction: row;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
}

.site-form label.chk input {
  width: 16px;
  height: 16px;
  accent-color: var(--accent);
}

.test-box {
  padding: 12px 14px;
  border: 1px dashed var(--border-strong);
  border-radius: var(--r-md);
  font-size: 13px;
}

.test-box .err {
  color: var(--danger);
}

.test-sample {
  display: flex;
  gap: 10px;
  margin-top: 10px;
}

.test-sample > div {
  width: 33%;
  color: var(--text-2);
  font-size: 11px;
}

.test-sample img {
  width: 100%;
  aspect-ratio: 16 / 9;
  margin-bottom: 4px;
  border-radius: 8px;
  background: var(--surface-3);
  object-fit: cover;
}

.form-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
}

.spacer {
  flex: 1;
}
</style>

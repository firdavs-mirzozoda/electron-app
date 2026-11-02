<script setup>
import { ref } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import { mdiClose, mdiPencil, mdiPlus, mdiTrashCan } from '@mdi/js'
import { useSites } from '../../composables/useSites'
import { blankSite, validateSite } from '../../lib/sites'

const props = defineProps({
  dark: Boolean,
  // runs a search with an unsaved site config: (site) => Promise<results>
  testSearch: { type: Function, required: true }
})
const emit = defineEmits(['close'])

const { sites, isBuiltin, canRemoveSite, saveSite, removeSite } = useSites()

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
  <div class="modal-backdrop" :class="{ dark }" @click.self="close">
    <div class="modal">
      <header>
        <h2>Источники</h2>
        <button class="icon-btn" @click="close">
          <svg-icon type="mdi" width="24" height="24" :path="mdiClose" />
        </button>
      </header>

      <template v-if="!editing">
        <ul class="site-list">
          <li v-for="s in sites" :key="s.id">
            <span class="site-name"> {{ s.name }} <em v-if="isBuiltin(s)">(встроенный)</em> </span>
            <span class="site-url">{{ s.homeUrl }}</span>
            <button class="icon-btn" title="Изменить" @click="openEditSite(s)">
              <svg-icon type="mdi" width="20" height="20" :path="mdiPencil" />
            </button>
            <button
              class="icon-btn"
              :title="isBuiltin(s) ? 'Сбросить' : 'Удалить'"
              :disabled="!canRemoveSite(s)"
              @click="deleteSite(s)"
            >
              <svg-icon type="mdi" width="20" height="20" :path="mdiTrashCan" />
            </button>
          </li>
        </ul>
        <button class="btn primary" @click="openAddSite">
          <svg-icon type="mdi" width="18" height="18" :path="mdiPlus" /> Добавить сайт
        </button>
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
              <input v-model="editing.search.submitSelector" placeholder='button[type="submit"]' />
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
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 2000;
}

.modal {
  width: min(680px, 94vw);
  max-height: 88vh;
  overflow: auto;
  background: #fff;
  color: #111;
  border-radius: 14px;
  padding: 20px 22px;
}

.modal-backdrop.dark .modal {
  background: #1b1b1b;
  color: #eee;
}

.modal header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}

.modal h2 {
  margin: 0;
  font-size: 18px;
}

.site-list {
  list-style: none;
  padding: 0;
  margin: 0 0 14px;
}

.site-list li {
  display: grid;
  grid-template-columns: 1fr auto auto;
  grid-template-areas: 'name edit del' 'url edit del';
  gap: 0 4px;
  align-items: center;
  padding: 10px 4px;
  border-bottom: 1px solid rgba(128, 128, 128, 0.2);
}

.site-list .site-name {
  grid-area: name;
  font-weight: 600;
}

.site-list .site-name em {
  font-weight: 400;
  opacity: 0.55;
  font-size: 12px;
}

.site-list .site-url {
  grid-area: url;
  font-size: 12px;
  opacity: 0.6;
  word-break: break-all;
}

.hint {
  font-size: 12px;
  opacity: 0.7;
  line-height: 1.5;
  margin-top: 14px;
}

.hint.compact {
  margin: 2px 0 0;
}

.hint code,
.site-form code {
  background: rgba(128, 128, 128, 0.18);
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 11px;
}

.site-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.site-form label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  opacity: 0.85;
}

.site-form input,
.site-form select {
  padding: 8px 10px;
  border-radius: 7px;
  border: 1px solid rgba(128, 128, 128, 0.4);
  background: transparent;
  color: inherit;
  font-size: 13px;
  outline: none;
}

.site-form input:focus,
.site-form select:focus {
  border-color: #2f7d32;
}

.site-form fieldset {
  border: 1px solid rgba(128, 128, 128, 0.3);
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.site-form legend {
  font-size: 12px;
  font-weight: 600;
  padding: 0 6px;
  opacity: 0.8;
}

.site-form label.row {
  flex-direction: row;
  align-items: center;
  gap: 8px;
}

.site-form label.row > span {
  min-width: 110px;
}

.site-form label.row input {
  flex: 1;
}

.site-form label.row input.narrow {
  flex: none;
  max-width: 90px;
}

.site-form label.chk {
  flex-direction: row;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

.test-box {
  border: 1px dashed rgba(128, 128, 128, 0.5);
  border-radius: 8px;
  padding: 10px;
  font-size: 13px;
}

.test-box .err {
  color: #d33;
}

.test-sample {
  display: flex;
  gap: 10px;
  margin-top: 8px;
}

.test-sample > div {
  width: 33%;
  font-size: 11px;
}

.test-sample img {
  width: 100%;
  aspect-ratio: 16/9;
  object-fit: cover;
  border-radius: 5px;
  background: #000;
}

.form-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}

.spacer {
  flex: 1;
}
</style>

<script setup>
import { computed, onMounted, reactive } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import {
  mdiArrowLeft,
  mdiEarth,
  mdiHeart,
  mdiHeartOutline,
  mdiLoading,
  mdiPlaylistPlay,
  mdiRefresh,
  mdiTelevisionOff
} from '@mdi/js'
import { flagUrl, useTv } from '../../composables/useTv'

defineProps({
  // the channel open in the player
  currentId: { type: String, default: '' },
  playing: Boolean
})
const emit = defineEmits(['select'])

const tv = useTv()
onMounted(() => tv.load())

// images that failed to load fall back to letters / an icon
const brokenLogo = reactive({})
const brokenFlag = reactive({})

const initials = (name) =>
  name
    .split(/[\s\-_.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase()

// the chosen playlist of the user's own, if that is what is open
const playlist = computed(() => tv.playlistOf(tv.country.value))
const playlistState = computed(() => (playlist.value ? tv.playlistData[playlist.value.id] : null))

const selected = computed(() =>
  playlist.value
    ? { name: playlist.value.id, label: playlist.value.name, code: '', count: 0 }
    : tv.countryByName.value.get(tv.country.value) || null
)

// typing a country's name offers that country next to the matching channels
const matchingCountries = computed(() => {
  const q = tv.query.value.trim().toLowerCase()
  if (q.length < 2 || tv.country.value !== 'all') return []
  return tv.countries.value.filter((c) => c.label.toLowerCase().includes(q)).slice(0, 8)
})

// a channel of a playlist has no country: its group is shown instead
const countryOf = (ch) =>
  ch.country ? tv.countryByName.value.get(ch.country) : { label: ch.categories[0] || '' }

const totalLabel = computed(
  () =>
    `${tv.channels.value.length.toLocaleString('ru')} каналов · ${tv.countries.value.length} стран`
)

const emptyText = computed(() =>
  tv.category.value === 'fav'
    ? 'В избранном пока пусто. Нажми на сердечко у канала.'
    : 'Ничего не найдено. Попробуй другое название или страну.'
)

// "All" / "Favourites" first, then the categories of this country
const chips = computed(() => [
  { id: 'all', label: 'Все' },
  ...(tv.favoriteCount.value
    ? [{ id: 'fav', label: `Избранное · ${tv.favoriteCount.value}` }]
    : []),
  ...tv.categories.value
])
</script>

<template>
  <section class="tv">
    <div class="tv-head">
      <div class="title-row">
        <button v-if="selected" class="back" @click="tv.pickCountry('all')">
          <svg-icon type="mdi" width="18" height="18" :path="mdiArrowLeft" />
          Все страны
        </button>
        <h2>
          <template v-if="selected">
            <img
              v-if="selected.code && !brokenFlag[selected.name]"
              class="flag-sm"
              :src="flagUrl(selected.code)"
              alt=""
              @error="brokenFlag[selected.name] = true"
            />
            {{ selected.label }}
            <span class="count">{{ tv.list.value.length }}</span>
          </template>
          <template v-else>ТВ в прямом эфире</template>
        </h2>
        <span v-if="!selected && tv.status.value === 'ready'" class="total">{{ totalLabel }}</span>
      </div>

      <div v-if="tv.status.value === 'ready'" class="chips">
        <button
          v-for="c in chips"
          :key="c.id"
          class="chip"
          :class="{ active: tv.category.value === c.id }"
          @click="tv.category.value = c.id"
        >
          {{ c.label }}
        </button>
      </div>

      <!-- how many of these channels answer right now -->
      <div v-if="tv.status.value === 'ready' && !tv.showCountries.value" class="health">
        <span class="health-text">
          <svg-icon
            v-if="tv.checking.value"
            type="mdi"
            class="spin"
            width="14"
            height="14"
            :path="mdiLoading"
          />
          <template v-if="tv.healthStats.value.checked">
            Работают {{ tv.healthStats.value.ok }}
            <template v-if="tv.healthStats.value.slow">
              · отвечают медленно {{ tv.healthStats.value.slow }}
            </template>
            · не работают {{ tv.healthStats.value.dead }}
            <template v-if="tv.healthStats.value.checked < tv.healthStats.value.total">
              · проверяю остальные
            </template>
          </template>
          <template v-else-if="tv.checking.value">Проверяю, какие каналы работают…</template>
        </span>
        <label class="only-working" title="Скрыть каналы, которые точно не работают">
          <input v-model="tv.onlyWorking.value" type="checkbox" />
          Скрыть нерабочие
        </label>
      </div>
    </div>

    <!-- a playlist of the user's own is its own download -->
    <div v-if="playlistState?.status === 'loading'" class="state">
      <svg-icon type="mdi" class="spin" width="26" height="26" :path="mdiLoading" />
      <span>Загружаю плейлист…</span>
    </div>
    <div v-else-if="playlistState?.status === 'error'" class="state error">
      <svg-icon type="mdi" width="30" height="30" :path="mdiTelevisionOff" />
      <span>Не удалось загрузить плейлист</span>
      <small>{{ playlistState.error }}</small>
      <button class="btn" @click="tv.loadPlaylist(playlist.id, true)">
        <svg-icon type="mdi" width="16" height="16" :path="mdiRefresh" /> Повторить
      </button>
    </div>

    <!-- loading / error -->
    <div v-else-if="tv.status.value === 'loading' || tv.status.value === 'idle'" class="state">
      <svg-icon type="mdi" class="spin" width="26" height="26" :path="mdiLoading" />
      <span>Загружаю каналы со всего мира…</span>
    </div>
    <div v-else-if="tv.status.value === 'error'" class="state error">
      <svg-icon type="mdi" width="30" height="30" :path="mdiTelevisionOff" />
      <span>Не удалось загрузить список каналов</span>
      <small>{{ tv.error.value }}</small>
      <button class="btn" @click="tv.load(true)">
        <svg-icon type="mdi" width="16" height="16" :path="mdiRefresh" /> Повторить
      </button>
    </div>

    <template v-else>
      <!-- start page: every country -->
      <div v-if="tv.showCountries.value" class="countries">
        <button
          v-for="p in tv.playlists.value"
          :key="p.id"
          class="country playlist"
          @click="tv.pickPlaylist(p.id)"
        >
          <span class="flag">
            <svg-icon type="mdi" width="22" height="22" :path="mdiPlaylistPlay" />
          </span>
          <span class="cname">{{ p.name }}</span>
          <span class="ccount">M3U</span>
        </button>
        <button
          v-for="(c, i) in tv.countries.value"
          :key="c.name"
          class="country"
          :style="{ '--i': Math.min(i, 24) }"
          @click="tv.pickCountry(c.name)"
        >
          <span class="flag">
            <img
              v-if="c.code && !brokenFlag[c.name]"
              :src="flagUrl(c.code)"
              alt=""
              loading="lazy"
              @error="brokenFlag[c.name] = true"
            />
            <svg-icon v-else type="mdi" width="22" height="22" :path="mdiEarth" />
          </span>
          <span class="cname">{{ c.label }}</span>
          <span class="ccount">{{ c.count }}</span>
        </button>
      </div>

      <!-- channels -->
      <template v-else>
        <div v-if="matchingCountries.length" class="found-countries">
          <span class="found-title">Страны</span>
          <button
            v-for="c in matchingCountries"
            :key="c.name"
            class="chip"
            @click="((tv.query.value = ''), tv.pickCountry(c.name))"
          >
            {{ c.label }} · {{ c.count }}
          </button>
        </div>

        <div v-if="!tv.list.value.length" class="state">
          <svg-icon type="mdi" width="30" height="30" :path="mdiTelevisionOff" />
          <span>{{ emptyText }}</span>
        </div>

        <div v-else class="channels">
          <article
            v-for="(ch, i) in tv.visible.value"
            :key="ch.id"
            class="channel"
            :class="{ current: ch.id === currentId, dead: tv.health[ch.id] === 'dead' }"
            :style="{ '--i': Math.min(i, 14) }"
            @click="emit('select', ch)"
          >
            <div class="logo-wrap">
              <img
                v-if="ch.logo && !brokenLogo[ch.id]"
                class="logo"
                :src="ch.logo"
                alt=""
                loading="lazy"
                referrerpolicy="no-referrer"
                @error="brokenLogo[ch.id] = true"
              />
              <span v-else class="initials">{{ initials(ch.name) }}</span>

              <span v-if="ch.id === currentId" class="badge now">
                <span class="bars" :class="{ paused: !playing }"><i></i><i></i><i></i></span>
                Смотришь
              </span>
              <span v-else-if="tv.health[ch.id] === 'dead'" class="badge off">Не работает</span>
              <span v-else-if="tv.health[ch.id] === 'slow'" class="badge slow">
                <i></i>Медленно
              </span>
              <span v-else class="badge live" :class="{ unknown: tv.health[ch.id] === undefined }">
                <i></i>LIVE
              </span>

              <span v-if="ch.quality" class="quality">{{ ch.quality }}</span>

              <button
                class="fav"
                :class="{ on: tv.isFavorite(ch.id) }"
                :title="tv.isFavorite(ch.id) ? 'Убрать из избранного' : 'В избранное'"
                @click.stop="tv.toggleFavorite(ch.id)"
              >
                <svg-icon
                  type="mdi"
                  width="17"
                  height="17"
                  :path="tv.isFavorite(ch.id) ? mdiHeart : mdiHeartOutline"
                />
              </button>
            </div>
            <div class="info">
              <h3 :title="ch.name">{{ ch.name }}</h3>
              <div class="meta">
                <template v-if="countryOf(ch)">{{ countryOf(ch).label }}</template>
                <span v-if="ch.geo" class="geo" title="Может не работать в вашем регионе">гео</span>
              </div>
            </div>
          </article>
        </div>

        <div v-if="tv.hasMore.value" class="more">
          <button class="btn" @click="tv.showMore()">Показать ещё</button>
        </div>
      </template>
    </template>
  </section>
</template>

<style scoped>
.tv-head {
  padding: 14px 0 6px;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 36px;
}

.title-row h2 {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 20px;
  font-weight: 650;
  letter-spacing: -0.02em;
}

.total {
  color: var(--text-3);
  font-size: 13px;
}

.count {
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--text-2);
  font: 500 12px/18px var(--font-mono);
}

.flag-sm {
  width: 28px;
  height: 20px;
  border-radius: 4px;
  object-fit: cover;
  box-shadow: 0 0 0 1px var(--border-strong);
}

.back {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px 0 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--text-2);
  font: 500 13px/1 var(--font-sans);
  cursor: pointer;
  transition:
    color 0.15s ease,
    border-color 0.15s ease;
}

.back:hover {
  border-color: var(--border-strong);
  color: var(--text);
}

.chips,
.found-countries {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 14px;
}

.found-countries {
  margin: 4px 0 6px;
}

.found-title {
  color: var(--text-3);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.chip {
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

/* ---------- states ---------- */
.state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 90px 0;
  color: var(--text-2);
  font-size: 14px;
  text-align: center;
}

.state small {
  max-width: 460px;
  color: var(--text-3);
  font-size: 12px;
}

.state .spin {
  color: var(--accent);
}

.state.error svg {
  color: var(--danger);
}

/* ---------- countries ---------- */
.countries {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 12px;
  padding: 16px 0;
}

.country {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface);
  color: var(--text);
  font: 500 14px/1.2 var(--font-sans);
  text-align: left;
  cursor: pointer;
  animation: card-in 0.4s var(--ease) both;
  animation-delay: calc(var(--i) * 18ms);
  transition:
    transform 0.2s var(--ease),
    border-color 0.15s ease,
    background 0.15s ease;
}

.country:hover {
  border-color: rgba(var(--accent-rgb), 0.5);
  background: var(--surface-2);
  transform: translateY(-2px);
}

.country.playlist .flag {
  background: var(--accent-soft);
  color: var(--accent-text);
}

.flag {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 32px;
  overflow: hidden;
  border-radius: 6px;
  background: var(--surface-3);
  color: var(--text-2);
  box-shadow: 0 0 0 1px var(--border-strong);
}

.flag img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.cname {
  display: -webkit-box;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  line-height: 1.25;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.ccount {
  flex: none;
  color: var(--text-3);
  font: 500 12px/1 var(--font-mono);
}

/* ---------- channels ---------- */
.channels {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 18px;
  padding: 16px 0;
}

.channel {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--surface);
  cursor: pointer;
  animation: card-in 0.4s var(--ease) both;
  animation-delay: calc(var(--i) * 30ms);
  transition:
    transform 0.25s var(--ease),
    border-color 0.2s ease,
    box-shadow 0.25s ease;
}

@keyframes card-in {
  from {
    opacity: 0;
    transform: translateY(12px) scale(0.98);
  }
}

.channel:hover {
  border-color: var(--border-strong);
  box-shadow: var(--shadow-card);
  transform: translateY(-3px);
}

.channel.current {
  border-color: rgba(var(--accent-rgb), 0.65);
  box-shadow: 0 0 0 1px rgba(var(--accent-rgb), 0.35);
}

/* logos come with transparent backgrounds and dark text, so the tile is always light */
.logo-wrap {
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  aspect-ratio: 16 / 9;
  background: linear-gradient(145deg, #f6f7fa, #e3e6ed);
}

.logo {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  padding: 19%;
  object-fit: contain;
  transition: transform 0.4s var(--ease);
}

.channel:hover .logo {
  transform: scale(1.06);
}

.initials {
  color: #6a7183;
  font-size: 30px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.badge {
  position: absolute;
  top: 8px;
  left: 8px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px 3px 8px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
}

.badge.live {
  background: rgba(10, 11, 14, 0.78);
  color: #fff;
}

.badge.live i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #ff4d5e;
  box-shadow: 0 0 0 0 rgba(255, 77, 94, 0.6);
  animation: ping 1.8s ease-out infinite;
}

@keyframes ping {
  to {
    box-shadow: 0 0 0 7px rgba(255, 77, 94, 0);
  }
}

.badge.live.unknown i {
  background: #9aa1b1;
  box-shadow: none;
  animation: none;
}

.badge.slow {
  background: rgba(10, 11, 14, 0.78);
  color: #ffd27a;
  letter-spacing: 0.02em;
}

.badge.slow i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #ffb020;
}

.badge.off {
  background: rgba(10, 11, 14, 0.78);
  color: #c9ced8;
  letter-spacing: 0.02em;
}

.channel.dead {
  opacity: 0.5;
}

.channel.dead:hover {
  opacity: 0.85;
}

.health {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-top: 14px;
  color: var(--text-3);
  font-size: 12px;
}

.health-text {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.only-working {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text-2);
  font-size: 13px;
  cursor: pointer;
  user-select: none;
}

.only-working input {
  width: 16px;
  height: 16px;
  accent-color: var(--accent);
  cursor: pointer;
}

.badge.now {
  background: var(--accent);
  color: var(--on-accent);
  letter-spacing: 0.02em;
}

.bars {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  height: 10px;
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

.quality {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 1px 7px;
  border-radius: 6px;
  background: rgba(10, 11, 14, 0.72);
  color: #fff;
  font: 500 10px/17px var(--font-mono);
}

.fav {
  position: absolute;
  top: 6px;
  right: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: none;
  border-radius: 50%;
  background: rgba(10, 11, 14, 0.62);
  color: #fff;
  cursor: pointer;
  opacity: 0;
  transition:
    opacity 0.2s ease,
    background 0.15s ease,
    transform 0.1s ease;
}

.channel:hover .fav,
.fav.on {
  opacity: 1;
}

.fav.on {
  color: #ff5c7a;
}

.fav:hover {
  background: rgba(10, 11, 14, 0.85);
}

.fav:active {
  transform: scale(0.88);
}

.info {
  padding: 11px 14px 13px;
}

.info h3 {
  overflow: hidden;
  color: var(--text);
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.005em;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 2px;
  overflow: hidden;
  color: var(--text-3);
  font-size: 12px;
  white-space: nowrap;
}

.geo {
  padding: 0 6px;
  border-radius: 999px;
  background: var(--surface-3);
  color: var(--text-2);
  font-size: 10px;
  font-weight: 600;
  line-height: 16px;
}

.more {
  display: flex;
  justify-content: center;
  padding: 6px 0 24px;
}
</style>

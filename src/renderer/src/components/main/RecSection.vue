<script setup>
import { ref } from 'vue'
import SvgIcon from '@jamescoyle/vue-icon'
import {
  mdiAccountCancelOutline,
  mdiAutoFix,
  mdiPlay,
  mdiRefresh,
  mdiThumbDownOutline
} from '@mdi/js'
import { useRecommendations } from '../../composables/useRecommendations'
import { INTERESTS, setInterests } from '../../lib/taste'

// The start screen's recommendations: a big top pick, then rows that say why they are
// there. Every card can be dismissed ("not interested", or the whole channel).
// A new user first picks a few interests.
const emit = defineEmits(['open'])
const { state, build, dismiss } = useRecommendations()

const chosen = ref(new Set())
function toggle(id) {
  const s = new Set(chosen.value)
  if (s.has(id)) s.delete(id)
  else s.add(id)
  chosen.value = s
}
function start() {
  setInterests([...chosen.value])
  build()
}

const fmtViews = (n) =>
  !n
    ? ''
    : n >= 1e9
      ? (n / 1e9).toFixed(1).replace('.0', '') + ' млрд'
      : n >= 1e6
        ? (n / 1e6).toFixed(1).replace('.0', '') + ' млн'
        : n >= 1e3
          ? Math.round(n / 1e3) + ' тыс.'
          : String(n)

// "channel · 12 тыс." without a dangling dot when one half is missing
const metaLine = (it, viewsSuffix = '') =>
  [it.channel, it.views && fmtViews(it.views) + viewsSuffix].filter(Boolean).join(' · ')
</script>

<template>
  <section class="foryou">
    <!-- first start: what do you like? -->
    <div v-if="state.needsInterests" class="onboard">
      <div class="onboard-icon">
        <svg-icon type="mdi" width="26" height="26" :path="mdiAutoFix" />
      </div>
      <h2>Что тебе интересно?</h2>
      <p>
        Выбери несколько тем — подберу видео. Дальше рекомендации учатся сами: по тому, что ты
        смотришь до конца, ищешь и узнаёшь через «Какая это песня».
      </p>
      <div class="chips">
        <button
          v-for="it in INTERESTS"
          :key="it.id"
          class="chip"
          :class="{ on: chosen.has(it.id) }"
          @click="toggle(it.id)"
        >
          {{ it.label }}
        </button>
      </div>
      <button class="go" :disabled="!chosen.size" @click="start">Показать рекомендации</button>
    </div>

    <template v-else-if="state.hero || state.rows.length || state.loading">
      <header class="rec-head">
        <h2><svg-icon type="mdi" width="20" height="20" :path="mdiAutoFix" /> Рекомендации</h2>
        <button
          class="refresh"
          :class="{ busy: state.loading }"
          title="Подобрать заново"
          @click="build(true)"
        >
          <svg-icon type="mdi" width="16" height="16" :path="mdiRefresh" />
          {{ state.loading ? 'Подбираю…' : 'Обновить' }}
        </button>
      </header>

      <!-- the top pick -->
      <article v-if="state.hero" class="hero" @click="emit('open', state.hero)">
        <div class="hero-bg" :style="{ backgroundImage: `url(${state.hero.img})` }"></div>
        <div class="hero-thumb">
          <img :src="state.hero.img" alt="" draggable="false" />
          <span class="hero-play"
            ><svg-icon type="mdi" width="30" height="30" :path="mdiPlay"
          /></span>
          <span v-if="state.hero.durations" class="dur">{{ state.hero.durations }}</span>
        </div>
        <div class="hero-text">
          <span class="badge">Лучшее для вас</span>
          <h3>{{ state.hero.title }}</h3>
          <p class="meta">
            {{ metaLine(state.hero, ' просмотров') }}
          </p>
          <p class="why">{{ state.hero.reason }}</p>
          <div class="hero-btns">
            <button class="watch" @click.stop="emit('open', state.hero)">
              <svg-icon type="mdi" width="18" height="18" :path="mdiPlay" /> Смотреть
            </button>
            <button class="ghost" title="Не интересно" @click.stop="dismiss(state.hero)">
              <svg-icon type="mdi" width="16" height="16" :path="mdiThumbDownOutline" />
            </button>
          </div>
        </div>
      </article>
      <div v-else-if="state.loading" class="hero skeleton"></div>

      <section v-for="row in state.rows" :key="row.id" class="row">
        <h4>{{ row.title }}</h4>
        <div class="strip">
          <article v-for="it in row.items" :key="it.vid" class="card" @click="emit('open', it)">
            <div class="thumb">
              <img :src="it.img" alt="" loading="lazy" draggable="false" />
              <span class="play"
                ><svg-icon type="mdi" width="22" height="22" :path="mdiPlay"
              /></span>
              <span v-if="it.durations" class="dur">{{ it.durations }}</span>
              <div class="acts" @click.stop>
                <button title="Не интересно" @click="dismiss(it)">
                  <svg-icon type="mdi" width="15" height="15" :path="mdiThumbDownOutline" />
                </button>
                <button
                  v-if="it.channel"
                  :title="`Не рекомендовать канал «${it.channel}»`"
                  @click="dismiss(it, true)"
                >
                  <svg-icon type="mdi" width="15" height="15" :path="mdiAccountCancelOutline" />
                </button>
              </div>
            </div>
            <p class="title" :title="it.title">{{ it.title }}</p>
            <p class="sub">
              {{ metaLine(it) }}
            </p>
            <p v-if="row.id === 'for-you' || row.id === 'discover'" class="why">{{ it.reason }}</p>
          </article>
        </div>
      </section>

      <div v-if="state.loading && !state.rows.length" class="row">
        <div class="strip">
          <div v-for="n in 5" :key="n" class="card sk"><div class="thumb"></div></div>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.foryou {
  margin-top: 26px;
}

/* ---------- first start ---------- */
.onboard {
  max-width: 760px;
  margin: 10px auto 0;
  padding: 30px 30px 26px;
  border: 1px solid var(--border);
  border-radius: 24px;
  background:
    radial-gradient(90% 70% at 50% 0%, rgba(var(--accent-rgb), 0.16), transparent 70%),
    var(--surface);
  text-align: center;
}

.onboard-icon {
  display: inline-flex;
  padding: 12px;
  border-radius: 16px;
  background: linear-gradient(
    135deg,
    var(--accent),
    color-mix(in oklab, var(--accent), #ff3df2 55%)
  );
  color: #fff;
  box-shadow: 0 10px 30px rgba(var(--accent-rgb), 0.45);
}

.onboard h2 {
  margin-top: 14px;
  font-size: 22px;
  letter-spacing: -0.02em;
}

.onboard p {
  max-width: 520px;
  margin: 8px auto 0;
  color: var(--text-2);
  font-size: 14px;
  line-height: 1.5;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 20px;
}

.chip {
  height: 36px;
  padding: 0 16px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--text);
  font: 600 13px var(--font-sans);
  cursor: pointer;
  transition:
    transform 0.15s,
    background 0.15s;
}

.chip:hover {
  transform: translateY(-1px);
}

.chip.on {
  border-color: transparent;
  background: linear-gradient(
    135deg,
    var(--accent),
    color-mix(in oklab, var(--accent), #ff3df2 55%)
  );
  color: #fff;
  box-shadow: 0 6px 18px rgba(var(--accent-rgb), 0.4);
}

.go {
  height: 42px;
  margin-top: 22px;
  padding: 0 26px;
  border: 0;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font: 700 14px var(--font-sans);
  cursor: pointer;
}

.go:disabled {
  opacity: 0.4;
  cursor: default;
}

/* ---------- head ---------- */
.rec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}

.rec-head h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 20px;
  letter-spacing: -0.02em;
}

.rec-head h2 svg {
  color: var(--accent);
}

.refresh {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 14px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: transparent;
  color: var(--text-2);
  font: 600 12px var(--font-sans);
  cursor: pointer;
}

.refresh:hover {
  color: var(--text);
  border-color: var(--border-strong);
}

.refresh.busy svg {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

/* ---------- the top pick ---------- */
.hero {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
  gap: 28px;
  align-items: center;
  min-height: 250px;
  padding: 22px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 24px;
  background: #0d0f14;
  cursor: pointer;
  isolation: isolate;
}

.hero.skeleton {
  display: block;
  height: 290px;
  background: linear-gradient(90deg, var(--surface), var(--surface-2), var(--surface));
  background-size: 200% 100%;
  animation: sk 1.4s ease-in-out infinite;
}

@keyframes sk {
  to {
    background-position: -200% 0;
  }
}

.hero-bg {
  position: absolute;
  inset: -30%;
  z-index: -1;
  background-position: center;
  background-size: cover;
  filter: blur(60px) saturate(1.5) brightness(0.55);
  transition: transform 6s ease;
}

.hero:hover .hero-bg {
  transform: scale(1.1);
}

.hero-thumb {
  position: relative;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border-radius: 16px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
}

.hero-thumb img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 0.5s var(--ease);
}

.hero:hover .hero-thumb img {
  transform: scale(1.04);
}

.hero-play {
  position: absolute;
  top: 50%;
  left: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 64px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.18);
  color: #fff;
  backdrop-filter: blur(8px);
  transform: translate(-50%, -50%);
  transition: background 0.2s;
}

.hero:hover .hero-play {
  background: var(--accent);
}

.hero-text {
  color: #fff;
}

.badge {
  display: inline-block;
  padding: 4px 10px;
  border-radius: 999px;
  background: linear-gradient(
    135deg,
    var(--accent),
    color-mix(in oklab, var(--accent), #ff3df2 55%)
  );
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.hero-text h3 {
  display: -webkit-box;
  margin-top: 12px;
  overflow: hidden;
  font-size: 24px;
  line-height: 1.25;
  letter-spacing: -0.02em;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
}

.meta {
  margin-top: 8px;
  color: rgba(255, 255, 255, 0.7);
  font-size: 14px;
}

.hero-text .why {
  margin-top: 4px;
  color: rgba(255, 255, 255, 0.5);
  font-size: 13px;
}

.hero-btns {
  display: flex;
  gap: 10px;
  margin-top: 18px;
}

.watch {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 42px;
  padding: 0 22px;
  border: 0;
  border-radius: 999px;
  background: #fff;
  color: #000;
  font: 700 14px var(--font-sans);
  cursor: pointer;
}

.ghost {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 42px;
  height: 42px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
  cursor: pointer;
}

.ghost:hover {
  background: rgba(255, 255, 255, 0.18);
}

/* ---------- rows ---------- */
.row {
  margin-top: 28px;
}

.row h4 {
  margin-bottom: 12px;
  font-size: 17px;
  font-weight: 650;
  letter-spacing: -0.02em;
}

.strip {
  display: grid;
  grid-auto-columns: 260px;
  grid-auto-flow: column;
  gap: 16px;
  padding-bottom: 8px;
  overflow-x: auto;
}

.card {
  min-width: 0;
  cursor: pointer;
}

.thumb {
  position: relative;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface-2);
}

.thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 0.4s var(--ease);
}

.card:hover .thumb img {
  transform: scale(1.05);
}

.play {
  position: absolute;
  top: 50%;
  left: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 42px;
  height: 42px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  opacity: 0;
  transform: translate(-50%, -50%) scale(0.85);
  transition:
    opacity 0.2s ease,
    transform 0.2s var(--ease);
}

.card:hover .play {
  opacity: 1;
  transform: translate(-50%, -50%) scale(1);
}

.dur {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 2px 6px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.75);
  color: #fff;
  font: 600 11px var(--font-mono);
}

.acts {
  position: absolute;
  top: 8px;
  right: 8px;
  display: flex;
  gap: 6px;
  opacity: 0;
  transition: opacity 0.2s;
}

.card:hover .acts {
  opacity: 1;
}

.acts button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
  cursor: pointer;
}

.acts button:hover {
  background: var(--accent);
}

.title {
  display: -webkit-box;
  margin-top: 8px;
  overflow: hidden;
  color: var(--text);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.sub {
  margin-top: 3px;
  overflow: hidden;
  color: var(--text-2);
  font-size: 12px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.card .why {
  margin-top: 2px;
  overflow: hidden;
  color: color-mix(in oklab, var(--accent), var(--text) 30%);
  font-size: 11.5px;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.sk .thumb {
  background: linear-gradient(90deg, var(--surface), var(--surface-2), var(--surface));
  background-size: 200% 100%;
  animation: sk 1.4s ease-in-out infinite;
}

@media (max-width: 900px) {
  .hero {
    grid-template-columns: 1fr;
  }
}
</style>

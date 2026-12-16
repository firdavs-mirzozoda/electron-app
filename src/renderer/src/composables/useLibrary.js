import { ref } from 'vue'
import { loadJSON, save } from '../lib/storage'
import { trackLater } from '../lib/taste'

// The user's own lists: where each video was left off ("continue watching"), the
// videos put aside for later, and the queue of what plays next.
// An entry is a search result ({ id, title, img, durations }) plus the source it came
// from (siteId), so it can be opened again the same way.

const PROGRESS_KEY = 'watchProgress'
const LATER_KEY = 'watchLater'
const QUEUE_KEY = 'playQueue'
const MAX_PROGRESS = 30

const list = (key) => {
  const v = loadJSON(key, [])
  return ref(Array.isArray(v) ? v.filter((x) => x && x.id) : [])
}

const progress = list(PROGRESS_KEY) // [{ ...item, siteId, time, duration, at }] newest first
const later = list(LATER_KEY)
const queue = list(QUEUE_KEY)

const pick = (item, siteId) => ({
  id: item.id,
  title: item.title || '',
  img: item.img || '',
  durations: item.durations || '',
  siteId: item.siteId || siteId || ''
})

/* ---------- continue watching ---------- */

// Called while a video plays. Short clips are not remembered, a video watched to the
// end is forgotten, the start of one (under 15 s) is not worth a place.
function saveProgress(item, siteId, time, duration) {
  if (!item?.id || !Number.isFinite(duration) || duration < 90) return
  const rest = progress.value.filter((p) => p.id !== item.id)
  if (time < 15 || time > duration * 0.95 || duration - time < 20) {
    if (rest.length !== progress.value.length) {
      progress.value = rest
      save(PROGRESS_KEY, rest)
    }
    return
  }
  progress.value = [
    {
      ...pick(item, siteId),
      time: Math.floor(time),
      duration: Math.floor(duration),
      at: Date.now()
    },
    ...rest
  ].slice(0, MAX_PROGRESS)
  save(PROGRESS_KEY, progress.value)
}

const progressOf = (id) => progress.value.find((p) => p.id === id) || null

function forgetProgress(id) {
  progress.value = progress.value.filter((p) => p.id !== id)
  save(PROGRESS_KEY, progress.value)
}

/* ---------- watch later ---------- */

const isLater = (id) => later.value.some((x) => x.id === id)

function toggleLater(item, siteId) {
  if (!isLater(item.id)) trackLater(item)
  later.value = isLater(item.id)
    ? later.value.filter((x) => x.id !== item.id)
    : [pick(item, siteId), ...later.value]
  save(LATER_KEY, later.value)
}

/* ---------- queue ---------- */

const inQueue = (id) => queue.value.some((x) => x.id === id)

function enqueue(item, siteId) {
  if (inQueue(item.id)) return
  queue.value = [...queue.value, pick(item, siteId)]
  save(QUEUE_KEY, queue.value)
}

// the next video to play, taken off the queue
function dequeue() {
  const [next, ...rest] = queue.value
  if (!next) return null
  queue.value = rest
  save(QUEUE_KEY, rest)
  return next
}

function removeFromQueue(id) {
  queue.value = queue.value.filter((x) => x.id !== id)
  save(QUEUE_KEY, queue.value)
}

function clearQueue() {
  queue.value = []
  save(QUEUE_KEY, [])
}

export function useLibrary() {
  return {
    progress,
    later,
    queue,
    saveProgress,
    progressOf,
    forgetProgress,
    isLater,
    toggleLater,
    inQueue,
    enqueue,
    dequeue,
    removeFromQueue,
    clearQueue
  }
}

import { ref } from 'vue'

// Recordings of live TV run in the main process; this mirrors their list
// ([{ id, title, url, startedAt, file, state }]) for the player and the header.
const recordings = ref([])
let subscribed = false

function subscribe() {
  if (subscribed || !window.api?.recList) return
  subscribed = true
  window.api
    .recList()
    .then((list) => (recordings.value = list))
    .catch(() => {})
  window.api.onRecUpdate((list) => (recordings.value = list))
}

export function useRecordings() {
  subscribe()
  return {
    recordings,
    start: (request) => window.api.recStart(request),
    stop: (id) => window.api.recStop(id),
    forget: (id) => window.api.recForget(id)
  }
}

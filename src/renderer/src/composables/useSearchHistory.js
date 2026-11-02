import { ref } from 'vue'
import { loadJSON, save } from '../lib/storage'

const KEY = 'searchList'

const stored = loadJSON(KEY, [])
const history = ref(Array.isArray(stored) ? stored : [])

function addToHistory(query) {
  if (history.value.includes(query)) return
  history.value.push(query)
  save(KEY, history.value)
}

function removeFromHistory(query) {
  history.value = history.value.filter((q) => q !== query)
  save(KEY, history.value)
}

export function useSearchHistory() {
  return { history, addToHistory, removeFromHistory }
}

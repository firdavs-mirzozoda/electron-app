import { computed, ref, watch } from 'vue'
import { BUILTIN_IDS, BUILTIN_SITES, slugify } from '../lib/sites'
import { loadJSON, loadString, save } from '../lib/storage'

const SITES_KEY = 'sites'

// Shared by every component: there is one list of sources per app.
// userSites is the persisted list; a user entry whose id matches a built-in
// overrides that built-in (so built-ins can be tweaked and reset).
const stored = loadJSON(SITES_KEY, [])
const userSites = ref(Array.isArray(stored) ? stored.filter((s) => s && s.id) : [])

const sites = computed(() => {
  const merged = BUILTIN_SITES.map((b) => userSites.value.find((u) => u.id === b.id) || b)
  for (const u of userSites.value) {
    if (!merged.some((m) => m.id === u.id)) merged.push(u)
  }
  return merged
})

const activeSiteId = ref(loadString('activeSite', 'youtube'))
const activeSite = computed(
  () => sites.value.find((s) => s.id === activeSiteId.value) || sites.value[0]
)
watch(activeSiteId, (v) => save('activeSite', v))

function isBuiltin(site) {
  return BUILTIN_IDS.includes(site.id)
}

// A built-in can only be "removed" (reset) once the user has overridden it.
function canRemoveSite(site) {
  return !isBuiltin(site) || userSites.value.some((u) => u.id === site.id)
}

function saveSite(site) {
  if (!site.id) site.id = slugify(site.name)
  const idx = userSites.value.findIndex((s) => s.id === site.id)
  if (idx >= 0) userSites.value.splice(idx, 1, site)
  else userSites.value.push(site)
  save(SITES_KEY, userSites.value)
  activeSiteId.value = site.id
}

function removeSite(site) {
  userSites.value = userSites.value.filter((s) => s.id !== site.id)
  save(SITES_KEY, userSites.value)
  if (activeSiteId.value === site.id && !sites.value.some((s) => s.id === site.id)) {
    activeSiteId.value = 'youtube'
  }
}

export function useSites() {
  return { sites, activeSiteId, activeSite, isBuiltin, canRemoveSite, saveSite, removeSite }
}

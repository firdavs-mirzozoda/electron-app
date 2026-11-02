const pad = (n) => (n < 10 ? '0' + n : String(n))

// Seconds → "m:ss" or "h:mm:ss".
export function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0))
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

// A duration from a search result: seconds (number or digit string), or text
// the site already formatted ("12:34"), which is kept as is.
export function fmtDuration(v) {
  if (v == null || v === '') return '-:--'
  if (typeof v === 'string' && !/^\d+$/.test(v.trim())) return v.trim()
  const s = Math.floor(Number(v))
  if (!isFinite(s) || s < 0) return '-:--'
  return fmtTime(s)
}

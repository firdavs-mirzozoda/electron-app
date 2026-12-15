import { fmtDuration } from './format'

// A search result: { id: video page URL, title, img, durations }.

function getPath(obj, path) {
  if (!path) return obj
  return String(path)
    .split('.')
    .reduce((acc, key) => (acc == null ? acc : acc[key]), obj)
}

async function searchViaApi(site, query) {
  const cfg = site.search
  const token = String(site.token || '').trim()
  if (cfg.apiUrl.includes('{token}') && !token) {
    throw new Error('нужен access_token — вставь его в настройках сайта')
  }
  const apiUrl = cfg.apiUrl
    .replace('{q}', encodeURIComponent(query))
    .replace('{token}', encodeURIComponent(token))
  // Routed through the main process — site APIs reject cross-site browser fetch.
  const json = await window.api.apiSearch(apiUrl)
  if (json && json.error) {
    throw new Error(json.error.error_msg || json.error.message || 'API error')
  }
  const arr = getPath(json, cfg.resultsPath)
  if (!Array.isArray(arr)) throw new Error('resultsPath не указывает на массив')
  const map = cfg.map || {}
  // idTemplate: "https://site/video{owner_id}_{id}" with {field} placeholders
  // filled from the item — for APIs that don't return a ready video URL.
  const itemId = (r) =>
    map.idTemplate
      ? map.idTemplate.replace(/\{([^}]+)\}/g, (_, k) => {
          const v = getPath(r, k.trim())
          return v == null ? '' : String(v)
        })
      : String(getPath(r, map.id) || '')
  return arr
    .map((r) => ({
      id: itemId(r),
      title: String(getPath(r, map.title) || '').trim(),
      img: String(getPath(r, map.img) || ''),
      durations: fmtDuration(map.duration ? getPath(r, map.duration) : '')
    }))
    .filter((v) => v.id && !/\{[^}]+\}/.test(v.id))
}

/* ------------------------------------------------------------------ *
 *  Generic <webview> scraping driven by a site config
 * ------------------------------------------------------------------ */

function navigateWebview(webview, targetUrl, zoom) {
  return new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      webview.removeEventListener('did-stop-loading', finish)
      try {
        webview.setZoomFactor(zoom || 0.25)
      } catch {
        // the page may not be attached yet; dom-ready sets the zoom too
      }
      // give a client-rendered page a moment to paint its results
      setTimeout(resolve, 400)
    }
    webview.addEventListener('did-stop-loading', finish)
    setTimeout(finish, 15000)
    try {
      if (webview.getURL() === targetUrl) webview.reload()
      else webview.src = targetUrl
    } catch {
      // getURL/reload throw before the webview has attached
      webview.src = targetUrl
    }
  })
}

// The scripts below run inside the site's page, so they are plain ES5 strings.

function buildSubmitScript(site, query) {
  return `
    (function () {
      var S = ${JSON.stringify(site.search || {})}
      var q = ${JSON.stringify(query)}
      var input = S.inputSelector ? document.querySelector(S.inputSelector) : null
      if (!input || input.type === 'file' || input.type === 'hidden') {
        input = Array.prototype.slice.call(document.querySelectorAll('input')).find(function (el) {
          return el.type !== 'file' && el.type !== 'hidden' && !el.disabled && el.offsetParent !== null
        })
      }
      if (!input) return false
      input.focus()
      input.value = q
      input.dispatchEvent(new Event('input', { bubbles: true }))
      var btn = S.submitSelector ? document.querySelector(S.submitSelector) : null
      if (btn) btn.click()
      else input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, which: 13, bubbles: true }))
      return true
    })()
  `
}

function buildScrapeScript(site, opts) {
  const cfg = Object.assign({}, site.scrape, opts || {})
  return `
    (function () {
      var CFG = ${JSON.stringify(cfg)}
      return new Promise(function (resolve) {
        var done = false, obs = null, timer = null
        function finish(d) {
          if (done) return
          done = true
          try { if (obs) obs.disconnect() } catch (e) {}
          clearTimeout(timer)
          resolve(Array.isArray(d) ? d : [])
        }
        function abs(u) { try { return new URL(u, location.href).href } catch (e) { return u || '' } }
        function txt(el) { return el ? (el.innerText || el.textContent || '').trim() : '' }
        function thumb(card) {
          var img = CFG.thumbSelector ? card.querySelector(CFG.thumbSelector) : null
          var src = ''
          if (img) {
            src = img.getAttribute(CFG.thumbAttr || 'src') || img.getAttribute('data-src') ||
              img.getAttribute('data-thumb') || img.currentSrc || ''
            if ((!src || src.indexOf('data:') === 0) && img.getAttribute('srcset')) {
              src = img.getAttribute('srcset').split(',')[0].trim().split(' ')[0]
            }
          }
          return src ? abs(src) : ''
        }
        function collect() {
          var cards = Array.prototype.slice.call(document.querySelectorAll(CFG.cardSelector))
          var seen = {}, out = []
          for (var i = 0; i < cards.length; i++) {
            var el = cards[i]
            var a = CFG.linkSelector
              ? el.querySelector(CFG.linkSelector)
              : (el.matches('a') ? el : el.querySelector('a'))
            var href = a ? abs(a.getAttribute(CFG.linkAttr || 'href') || a.href || '') : ''
            if (!href || seen[href]) continue
            seen[href] = 1
            var img = thumb(el)
            if (!img && CFG.thumbFromLink && CFG.thumbFromLink.pattern) {
              try {
                var m = href.match(new RegExp(CFG.thumbFromLink.pattern))
                if (m) img = CFG.thumbFromLink.template.replace('$1', m[1])
              } catch (e) {}
            }
            out.push({
              id: href,
              title: CFG.titleSelector ? txt(el.querySelector(CFG.titleSelector)) : txt(el).slice(0, 200),
              img: img,
              durations: CFG.durationSelector ? (txt(el.querySelector(CFG.durationSelector)) || '--:--') : '--:--'
            })
          }
          return out
        }
        var need = CFG.minResults || 6
        if (CFG.append) {
          if (document.scrollingElement) document.scrollingElement.scrollTop = document.scrollingElement.scrollHeight
          timer = setTimeout(function () { finish(collect()) }, 2500)
          return
        }
        if (document.querySelectorAll(CFG.cardSelector).length >= need) { finish(collect()); return }
        obs = new MutationObserver(function () {
          if (document.querySelectorAll(CFG.cardSelector).length >= need) finish(collect())
          else if (CFG.scrollToLoad && document.scrollingElement) {
            document.scrollingElement.scrollTop = document.scrollingElement.scrollHeight
          }
        })
        if (document.body) obs.observe(document.body, { childList: true, subtree: true })
        timer = setTimeout(function () { finish(collect()) }, 9000)
      })
    })()
  `
}

// opts.append: load the next page of the current results (scroll the webview).
// VK is searched without a token through the main process (see src/main/vk.js), whatever
// an older saved setting of the VK source says; the next page continues from `offset`.
const vkPaging = { query: '', offset: 0 }
async function searchVk(query, append) {
  if (!append || vkPaging.query !== query) vkPaging.offset = 0
  vkPaging.query = query
  const found = await window.api.vkSearch(query, vkPaging.offset)
  vkPaging.offset += found.length
  return found
}

export async function scrapeSite(webview, site, query, opts) {
  const cfg = site.search || {}

  if (site.id === 'vk' || cfg.mode === 'vk') return await searchVk(query, !!opts?.append)

  if (cfg.mode === 'api') {
    if (opts && opts.append) return [] // API mode: single page for now
    return await searchViaApi(site, query)
  }

  if (!webview) return []
  if (!opts || !opts.append) {
    const target =
      cfg.mode === 'url' && cfg.urlTemplate
        ? cfg.urlTemplate.replace('{q}', encodeURIComponent(query))
        : site.homeUrl || 'about:blank'
    await navigateWebview(webview, target, site.zoom)
    if (cfg.mode !== 'url') {
      try {
        await webview.executeJavaScript(buildSubmitScript(site, query))
      } catch (e) {
        console.error('submit failed', e)
      }
    }
  }
  return await webview.executeJavaScript(buildScrapeScript(site, opts))
}

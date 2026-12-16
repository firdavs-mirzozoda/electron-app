import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

// The only bridge between the page and the main process (see src/main/index.js).
const api = {
  play: (url, format) => ipcRenderer.invoke('yt-play', url, format),
  apiSearch: (url) => ipcRenderer.invoke('api-search', url),
  vkSearch: (query, offset) => ipcRenderer.invoke('vk-search', query, offset),
  // recommendations: { kind: 'search' | 'mix' | 'channel', q | id, limit } -> items
  recFetch: (req) => ipcRenderer.invoke('rec-fetch', req),
  shazam: (signature) => ipcRenderer.invoke('shazam-recognize', signature),
  shazamLink: (link) => ipcRenderer.invoke('shazam-link', link),
  instagramStatus: () => ipcRenderer.invoke('instagram-status'),
  instagramLogin: () => ipcRenderer.invoke('instagram-login'),
  instagramLogout: () => ipcRenderer.invoke('instagram-logout'),
  shazamFile: (path) => ipcRenderer.invoke('shazam-file', path),
  // where a picked or dropped file lies on disk ('' for one that is not on disk)
  filePath: (file) => webUtils.getPathForFile(file),
  tvChannels: () => ipcRenderer.invoke('tv-channels'),
  tvGuide: (request) => ipcRenderer.invoke('tv-guide', request),
  subtitles: (url) => ipcRenderer.invoke('subs-fetch', url),
  saveCapture: (bytes, title) => ipcRenderer.invoke('capture-save', bytes, title),
  showInFolder: (file) => ipcRenderer.invoke('show-in-folder', file),
  saveClip: (request) => ipcRenderer.invoke('clip-save', request),
  onClipProgress: (callback) => ipcRenderer.on('clip-progress', (_e, job) => callback(job)),
  recStart: (request) => ipcRenderer.invoke('rec-start', request),
  recStop: (id) => ipcRenderer.invoke('rec-stop', id),
  recList: () => ipcRenderer.invoke('rec-list'),
  recForget: (id) => ipcRenderer.invoke('rec-forget', id),
  onRecUpdate: (callback) => ipcRenderer.on('rec-update', (_e, list) => callback(list)),
  pipOpen: (payload) => ipcRenderer.invoke('pip-open', payload),
  pipState: (state) => ipcRenderer.send('pip-state', state),
  pipBack: (state) => ipcRenderer.send('pip-back', state),
  pipClose: () => ipcRenderer.send('pip-close'),
  onPipSource: (callback) => ipcRenderer.on('pip-source', (_e, payload) => callback(payload)),
  onPipClosed: (callback) => ipcRenderer.on('pip-closed', (_e, state) => callback(state)),
  remoteStart: () => ipcRenderer.invoke('remote-start'),
  remoteStop: () => ipcRenderer.invoke('remote-stop'),
  remoteState: (state) => ipcRenderer.send('remote-state', state),
  remoteLists: (lists) => ipcRenderer.send('remote-lists', lists),
  remoteStatus: () => ipcRenderer.invoke('remote-status'),
  remoteReset: () => ipcRenderer.invoke('remote-reset'),
  onRemoteCommand: (callback) => ipcRenderer.on('remote-cmd', (_e, command) => callback(command)),
  tvProbe: (items) => ipcRenderer.invoke('tv-probe', items),
  movieFind: (request) => ipcRenderer.invoke('movie-find', request),
  tvPlaylist: (url) => ipcRenderer.invoke('tv-playlist', url),
  onTvUpdated: (callback) => ipcRenderer.on('tv-updated', () => callback()),
  tvSession: (headers) => ipcRenderer.invoke('tv-session', headers),
  download: (url, quality) => ipcRenderer.invoke('download', url, quality),
  onDownloadProgress: (callback) =>
    ipcRenderer.on('download-progress', (_e, percent) => callback(percent)),
  minimize: () => ipcRenderer.send('window-minimize'),
  maximize: () => ipcRenderer.send('window-maximize'),
  close: () => ipcRenderer.send('window-close'),
  isMaximized: () => ipcRenderer.invoke('window-is-maximized'),
  onMaximizeChange: (callback) =>
    ipcRenderer.on('window-maximized-change', (_e, val) => callback(val)),
  setAppIcon: (pngDataUrl) => ipcRenderer.send('set-app-icon', pngDataUrl)
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  window.electron = electronAPI
  window.api = api
}

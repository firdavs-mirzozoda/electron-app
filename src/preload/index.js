import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

// The only bridge between the page and the main process (see src/main/index.js).
const api = {
  play: (url, format) => ipcRenderer.invoke('yt-play', url, format),
  apiSearch: (url) => ipcRenderer.invoke('api-search', url),
  shazam: (signature) => ipcRenderer.invoke('shazam-recognize', signature),
  tvChannels: () => ipcRenderer.invoke('tv-channels'),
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

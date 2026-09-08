import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

// expose electron toolkit API (если нужно)
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    
    contextBridge.exposeInMainWorld('api', {
      mediaCaptured: (callback)=>{
        ipcRenderer.on('media-captured', (e, data) => {
          console.log(data);
          callback(data)
          
        })
      },
      getInfo: (url) => ipcRenderer.invoke('yt-info', url),
      getStream: (url, format) => ipcRenderer.invoke('yt-stream', url, format),
      apiSearch: (url) => ipcRenderer.invoke('api-search', url),
      download: (url, quality) => ipcRenderer.invoke('download', url, quality),
      downloading: (callback) => ipcRenderer.on('download-progress', (event, persent)=> callback(persent)), 
      minimmize:  () => ipcRenderer.send('window-minimize'), 
      maximize:  () => ipcRenderer.send('window-maximize'), 
      close:  () => ipcRenderer.send('window-close'), 
    })

  } catch (error) {
    console.error(error)
  }
} else {
  window.electron = electronAPI

  window.api = {
    mediaCaptured: (callback)=>{
        ipcRenderer.on('media-captured', (e, data) => {
          console.log(data);
          callback(data)
          
        })
      },
    getInfo: (url) => ipcRenderer.invoke('yt-info', url),
    getStream: (url, format) => ipcRenderer.invoke('yt-stream', url, format),
    apiSearch: (url) => ipcRenderer.invoke('api-search', url),
    download: (url, quality) => ipcRenderer.invoke('download', url, quality),
    downloading:(callback) => ipcRenderer.on('download-progress', (event, persent)=> callback(persent))

  }
}

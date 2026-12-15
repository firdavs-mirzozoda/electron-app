import { BrowserWindow, screen } from 'electron'

// The floating player: a small frameless window that stays above every other window, in
// the lower right corner, keeping 16:9 when resized. It plays the same stream from the
// moment the main window left off; closing it (or "back") hands the moment back.

let pip = null
let last = { time: 0 }

export const pipContentsId = () => (pip && !pip.isDestroyed() ? pip.webContents.id : -1)

export function openPip(payload, { mainWindow, preload, load }) {
  last = { time: payload?.source?.startAt || 0 }
  if (pip && !pip.isDestroyed()) {
    pip.webContents.send('pip-source', payload)
    pip.showInactive()
    return
  }
  const { workArea } = screen.getDisplayMatching(mainWindow.getBounds())
  const width = 480
  const height = 270
  pip = new BrowserWindow({
    width,
    height,
    minWidth: 256,
    minHeight: 144,
    x: workArea.x + workArea.width - width - 24,
    y: workArea.y + workArea.height - height - 24,
    frame: false,
    // shown without taking the keyboard from whatever the user works in
    show: false,
    alwaysOnTop: true,
    resizable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: '#000000',
    title: 'Media Player',
    webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: false }
  })
  // above full-screen apps too
  pip.setAlwaysOnTop(true, 'screen-saver')
  pip.setAspectRatio(16 / 9)
  pip.once('ready-to-show', () => pip?.showInactive())
  load(pip, 'pip')
  pip.webContents.once('did-finish-load', () => pip?.webContents.send('pip-source', payload))
  pip.on('closed', () => {
    pip = null
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send('pip-closed', { ...last })
  })
}

// the floating player reports where it is, so closing it can resume there
export function pipState(state) {
  if (state && Number.isFinite(state.time)) last = { ...last, time: state.time }
}

// "back to the app": the main window takes over at this moment
export function pipBack(state, mainWindow) {
  pipState(state)
  last.back = true
  if (!mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
  pip?.close()
}

export function closePip() {
  pip?.close()
}

// Still frames for "what film is this?": JPEG bytes of a picture, of a video file's
// frames, or of what a <video> element shows right now.

const MAX_SIDE = 1280

function canvasFor(width, height, maxSide = MAX_SIDE) {
  const k = Math.min(1, maxSide / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * k))
  canvas.height = Math.max(1, Math.round(height * k))
  return canvas
}

function toJpeg(canvas, type = 'image/jpeg') {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(
        async (blob) =>
          blob ? resolve(await blob.arrayBuffer()) : reject(new Error('empty frame')),
        type,
        0.88
      )
    } catch (e) {
      reject(e)
    }
  })
}

// What the player shows now. A stream that sends no CORS permission taints the canvas,
// and the browser then refuses to give the picture away. `full`: a full-size PNG
// (a screenshot), otherwise a JPEG of at most 1280 px (enough to recognise a film).
export async function frameOfVideo(video, full = false) {
  if (!video || !video.videoWidth) throw new Error('Видео ещё не загрузилось')
  const canvas = canvasFor(video.videoWidth, video.videoHeight, full ? Infinity : MAX_SIDE)
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
  try {
    return await toJpeg(canvas, full ? 'image/png' : 'image/jpeg')
  } catch {
    throw new Error('Этот поток не разрешает снимать кадры')
  }
}

function seekTo(video, time) {
  return new Promise((resolve, reject) => {
    const done = () => {
      video.removeEventListener('seeked', done)
      resolve()
    }
    video.addEventListener('seeked', done)
    video.addEventListener('error', () => reject(new Error('Не удалось прочитать видео')), {
      once: true
    })
    video.currentTime = time
  })
}

// An image file or a video file -> up to three JPEG frames (a video: 30 %, 55 %, 80 %).
export async function framesOfFile(file) {
  const url = URL.createObjectURL(file)
  try {
    if (file.type.startsWith('image/')) {
      const bitmap = await createImageBitmap(file)
      const canvas = canvasFor(bitmap.width, bitmap.height)
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      return [await toJpeg(canvas)]
    }
    if (!file.type.startsWith('video/')) throw new Error('Нужна картинка или видео')

    const video = document.createElement('video')
    video.muted = true
    video.preload = 'auto'
    video.src = url
    await new Promise((resolve, reject) => {
      video.addEventListener('loadeddata', resolve, { once: true })
      video.addEventListener('error', () => reject(new Error('Не удалось открыть видео')), {
        once: true
      })
    })
    const frames = []
    for (const at of [0.3, 0.55, 0.8]) {
      await seekTo(video, video.duration * at)
      frames.push(await frameOfVideo(video))
    }
    return frames
  } finally {
    URL.revokeObjectURL(url)
  }
}

export const bytesToUrl = (bytes) => URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }))

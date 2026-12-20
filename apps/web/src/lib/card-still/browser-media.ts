import type { CapturedImage, CardStillMedia } from './exchange'
import type { Rect, Size } from './region'
import { videoFrameWithin } from './region'

declare global {
  // Chromium ships grabFrame(); TypeScript's DOM lib leaves it out.
  interface ImageCapture {
    grabFrame?: () => Promise<ImageBitmap>
  }
}

const JPEG_QUALITY = 0.92

function hasImageCapture(): boolean {
  return typeof globalThis.ImageCapture === 'function'
}

function videoSizeOf(track: MediaStreamTrack): Size | null {
  const { width, height } = track.getSettings()
  return width && height ? { width, height } : null
}

async function takeFullResPhoto(track: MediaStreamTrack): Promise<Blob> {
  const capture = new ImageCapture(track)
  try {
    const { imageWidth, imageHeight } = await capture.getPhotoCapabilities()
    return await capture.takePhoto({
      imageWidth: imageWidth?.max,
      imageHeight: imageHeight?.max,
    })
  } catch {
    // Some cameras reject explicit sizes; let the browser pick.
    return capture.takePhoto()
  }
}

/** Draw the track's current frame through a detached <video> element. */
async function grabFrameViaVideo(
  track: MediaStreamTrack,
): Promise<ImageBitmap> {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = new MediaStream([track])
  try {
    await video.play()
    if (video.videoWidth === 0) {
      await new Promise<void>((resolve, reject) => {
        video.addEventListener('loadeddata', () => resolve(), { once: true })
        video.addEventListener('error', () => reject(new Error('No frame')), {
          once: true,
        })
      })
    }
    return await createImageBitmap(video)
  } finally {
    video.pause()
    video.srcObject = null
  }
}

async function grabFrame(track: MediaStreamTrack): Promise<CapturedImage> {
  let bitmap: ImageBitmap | null = null
  if (hasImageCapture()) {
    bitmap =
      (await new ImageCapture(track).grabFrame?.().catch(() => null)) ?? null
  }
  bitmap ??= await grabFrameViaVideo(track)
  return {
    source: bitmap,
    frame: { x: 0, y: 0, width: bitmap.width, height: bitmap.height },
  }
}

async function encodeJpeg(
  source: CanvasImageSource,
  region: Rect,
): Promise<Blob> {
  if (typeof OffscreenCanvas === 'function') {
    const canvas = new OffscreenCanvas(region.width, region.height)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('No 2D canvas context')
    drawRegion(context, source, region)
    return canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY })
  }

  const canvas = document.createElement('canvas')
  canvas.width = region.width
  canvas.height = region.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('No 2D canvas context')
  drawRegion(context, source, region)
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error('JPEG encode failed')),
      'image/jpeg',
      JPEG_QUALITY,
    )
  })
}

function drawRegion(
  context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
  source: CanvasImageSource,
  region: Rect,
) {
  context.drawImage(
    source,
    region.x,
    region.y,
    region.width,
    region.height,
    0,
    0,
    region.width,
    region.height,
  )
}

/** Card still capture and encoding with the browser's camera and canvas APIs. */
export function createBrowserCardStillMedia(): CardStillMedia {
  return {
    async captureStill(track) {
      if (hasImageCapture()) {
        try {
          const bitmap = await createImageBitmap(await takeFullResPhoto(track))
          return {
            source: bitmap,
            frame: videoFrameWithin(bitmap, videoSizeOf(track)),
          }
        } catch {
          // takePhoto is unsupported for this camera; use a video frame.
        }
      }
      return grabFrame(track)
    },
    grabFrame,
    async encodeRegion(image, region) {
      try {
        return await encodeJpeg(image.source, region)
      } finally {
        // Each captured image is encoded once; free its pixels right away.
        if (image.source instanceof ImageBitmap) image.source.close()
      }
    },
  }
}

export interface Size {
  width: number
  height: number
}

export interface Rect extends Size {
  x: number
  y: number
}

/** A point relative to a video frame, each axis in 0..1. */
export interface RelativePoint {
  x: number
  y: number
}

/**
 * Assumed height of a card in a camera frame, as a fraction of the frame's
 * shorter side. A table-top camera usually shows a card at 15–25% of the frame.
 */
const CARD_HEIGHT_FRACTION = 0.2

/**
 * The region a card still is cut to: a square about 2× a card's height (so a
 * rotated card still fits) centered on `point`, shifted to stay inside `frame`.
 */
export function cardStillRegion(frame: Rect, point: RelativePoint): Rect {
  const cardHeight = Math.min(frame.width, frame.height) * CARD_HEIGHT_FRACTION
  const width = Math.min(Math.round(cardHeight * 2), frame.width)
  const height = Math.min(Math.round(cardHeight * 2), frame.height)

  const centerX = frame.x + clamp01(point.x) * frame.width
  const centerY = frame.y + clamp01(point.y) * frame.height

  return {
    x: Math.round(
      clamp(centerX - width / 2, frame.x, frame.x + frame.width - width),
    ),
    y: Math.round(
      clamp(centerY - height / 2, frame.y, frame.y + frame.height - height),
    ),
    width,
    height,
  }
}

/**
 * The part of a captured image that shows what the video track shows. A photo
 * can cover more of the sensor than the video (e.g. 4:3 photo, 16:9 video);
 * browsers center-crop the video, so do the same here so that points relative
 * to the video frame land on the same spot in the photo.
 */
export function videoFrameWithin(image: Size, video: Size | null): Rect {
  const whole = { x: 0, y: 0, width: image.width, height: image.height }
  if (!video || video.width <= 0 || video.height <= 0) return whole

  const videoAspect = video.width / video.height
  const imageAspect = image.width / image.height
  if (Math.abs(videoAspect - imageAspect) < 0.01) return whole

  if (imageAspect > videoAspect) {
    const width = Math.round(image.height * videoAspect)
    return {
      x: Math.round((image.width - width) / 2),
      y: 0,
      width,
      height: image.height,
    }
  }
  const height = Math.round(image.width / videoAspect)
  return {
    x: 0,
    y: Math.round((image.height - height) / 2),
    width: image.width,
    height,
  }
}

function clamp01(value: number): number {
  return clamp(Number.isFinite(value) ? value : 0.5, 0, 1)
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

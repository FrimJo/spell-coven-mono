import { z } from 'zod'

import type { Rect, RelativePoint } from './region'
import { cardStillRegion } from './region'

/**
 * Card still exchange: a player asks the camera owner's device for a
 * full-resolution image cut to a region around a point in a video tile.
 * See docs/adr/0001-card-stills-from-camera-owner.md.
 */

export interface CardStillRequest {
  /** Identity of the participant publishing the camera (may be a phone). */
  participantIdentity: string
  trackSid: string
  point: RelativePoint
}

/** An image and the part of it that matches the video track's frame. */
export interface CapturedImage {
  source: CanvasImageSource
  frame: Rect
}

/** Camera access and image encoding (browser APIs in the app). */
export interface CardStillMedia {
  /** Full-resolution capture from the camera behind a local track. */
  captureStill: (track: MediaStreamTrack) => Promise<CapturedImage>
  /** The current frame of a track as it is received or shown. */
  grabFrame: (track: MediaStreamTrack) => Promise<CapturedImage>
  /** Cut `region` from the image and encode it as JPEG. */
  encodeRegion: (image: CapturedImage, region: Rect) => Promise<Blob>
}

/** Messaging between participants (LiveKit RPC and byte streams in the app). */
export interface CardStillTransport {
  localIdentity: () => string
  localVideoTrack: (trackSid: string) => MediaStreamTrack | null
  remoteVideoTrack: (
    identity: string,
    trackSid: string,
  ) => MediaStreamTrack | null
  participantName: (identity: string) => string | null
  /** Ask `destination` for a still. Rejects if it cannot or will not answer. */
  sendRequest: (destination: string, payload: string) => Promise<void>
  handleRequests: (
    handler: (callerIdentity: string, payload: string) => Promise<void>,
  ) => () => void
  sendStill: (
    destination: string,
    requestId: string,
    still: Blob,
  ) => Promise<void>
  handleStills: (
    handler: (
      senderIdentity: string,
      requestId: string,
      still: Promise<Blob>,
    ) => void,
  ) => () => void
}

/** How long to wait for the owner's still before using the received frame. */
export const CARD_STILL_TIMEOUT_MS = 2_000

const requestPayloadSchema = z.object({
  requestId: z.string().min(1),
  trackSid: z.string().min(1),
  point: z.object({ x: z.number(), y: z.number() }),
})

interface RequesterOptions {
  transport: CardStillTransport
  media: CardStillMedia
  timeoutMs?: number
}

export interface CardStillRequester {
  /**
   * Resolves with a JPEG card still, from the camera owner if it answers in
   * time, else cut from the frame this client has. `null` if both fail.
   */
  requestCardStill: (request: CardStillRequest) => Promise<Blob | null>
  dispose: () => void
}

export function createCardStillRequester({
  transport,
  media,
  timeoutMs = CARD_STILL_TIMEOUT_MS,
}: RequesterOptions): CardStillRequester {
  const pending = new Map<
    string,
    { from: string; resolve: (still: Blob | undefined) => void }
  >()

  const stopHandlingStills = transport.handleStills(
    (sender, requestId, still) => {
      const waiting = pending.get(requestId)
      if (!waiting || waiting.from !== sender) {
        // Late (after the fallback) or unasked-for: drop it.
        still.catch(() => {})
        return
      }
      pending.delete(requestId)
      still.then(waiting.resolve, () => waiting.resolve(undefined))
    },
  )

  const isOwnCamera = (request: CardStillRequest) =>
    request.participantIdentity === transport.localIdentity()

  /** The track behind the tile, as this client has it. */
  const trackFor = (request: CardStillRequest) =>
    isOwnCamera(request)
      ? transport.localVideoTrack(request.trackSid)
      : transport.remoteVideoTrack(
          request.participantIdentity,
          request.trackSid,
        )

  async function stillFromOwner(
    request: CardStillRequest,
  ): Promise<Blob | undefined> {
    if (isOwnCamera(request)) {
      const track = trackFor(request)
      if (!track) return undefined
      return cutRegion(media, await media.captureStill(track), request.point)
    }

    const requestId = crypto.randomUUID()
    const delivered = new Promise<Blob | undefined>((resolve) => {
      pending.set(requestId, { from: request.participantIdentity, resolve })
    })
    const payload = JSON.stringify({
      requestId,
      trackSid: request.trackSid,
      point: request.point,
    } satisfies z.infer<typeof requestPayloadSchema>)
    // A failed request means no still is coming; stop waiting right away.
    const failed = transport
      .sendRequest(request.participantIdentity, payload)
      .then(
        () => new Promise<never>(() => {}),
        () => undefined,
      )
    try {
      return await Promise.race([delivered, failed])
    } finally {
      pending.delete(requestId)
    }
  }

  async function stillFromReceivedFrame(
    request: CardStillRequest,
  ): Promise<Blob | undefined> {
    const track = trackFor(request)
    if (!track) return undefined
    return cutRegion(media, await media.grabFrame(track), request.point)
  }

  return {
    async requestCardStill(request) {
      const still = await withTimeout(stillFromOwner(request), timeoutMs)
      // The received track may deliver no frame (paused or muted), so the
      // fallback is time-limited too.
      return (
        still ??
        (await withTimeout(stillFromReceivedFrame(request), timeoutMs)) ??
        null
      )
    },
    dispose() {
      stopHandlingStills()
      for (const waiting of pending.values()) waiting.resolve(undefined)
      pending.clear()
    },
  }
}

interface ResponderOptions {
  transport: CardStillTransport
  media: CardStillMedia
  /** Tell the camera owner that `requesterName` took a still of their camera. */
  notifyCaptured: (requesterName: string) => void
  /** Requests from these callers are the owner's own: no notification. */
  isOwnCaller?: (callerIdentity: string) => boolean
}

/**
 * Answer card still requests for the cameras this participant publishes.
 * Returns a function that stops answering.
 */
export function createCardStillResponder({
  transport,
  media,
  notifyCaptured,
  isOwnCaller = () => false,
}: ResponderOptions): () => void {
  return transport.handleRequests(async (callerIdentity, payload) => {
    const request = requestPayloadSchema.parse(JSON.parse(payload))
    const track = transport.localVideoTrack(request.trackSid)
    if (!track) throw new Error(`No local video track ${request.trackSid}`)

    if (!isOwnCaller(callerIdentity)) {
      notifyCaptured(transport.participantName(callerIdentity) ?? 'Someone')
    }

    const image = await media.captureStill(track)
    const still = await cutRegion(media, image, request.point)
    await transport.sendStill(callerIdentity, request.requestId, still)
  })
}

/** Text of the toast that tells a camera owner a card still was taken. */
export function cardStillCapturedMessage(requesterName: string): string {
  return `${requesterName} identified a card on your camera`
}

/** Resolves `undefined` if `promise` rejects or takes longer than `ms`. */
async function withTimeout<T>(
  promise: Promise<T | undefined>,
  ms: number,
): Promise<T | undefined> {
  let timeOut = () => {}
  const timedOut = new Promise<undefined>((resolve) => {
    timeOut = () => resolve(undefined)
  })
  const timer = setTimeout(timeOut, ms)
  try {
    return await Promise.race([promise.catch(() => undefined), timedOut])
  } finally {
    clearTimeout(timer)
  }
}

function cutRegion(
  media: CardStillMedia,
  image: CapturedImage,
  point: RelativePoint,
): Promise<Blob> {
  return media.encodeRegion(image, cardStillRegion(image.frame, point))
}

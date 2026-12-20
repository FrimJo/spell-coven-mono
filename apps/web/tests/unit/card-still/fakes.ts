import type {
  CapturedImage,
  CardStillMedia,
  CardStillTransport,
} from '@/lib/card-still/exchange'
import type { Rect } from '@/lib/card-still/region'

interface FakeParticipant {
  identity: string
  name: string
  /** Tracks this participant publishes, by track sid. */
  tracks?: Record<string, FakeTrack>
}

/** Stands in for a MediaStreamTrack; `label` names the camera behind it. */
export interface FakeTrack {
  label: string
}

type RequestHandler = (caller: string, payload: string) => Promise<void>
type StillHandler = (
  sender: string,
  requestId: string,
  blob: Promise<Blob>,
) => void

/**
 * An in-memory room: transports for several participants that deliver RPC
 * requests and byte streams to each other, like LiveKit does.
 */
export function createFakeRoom(participants: FakeParticipant[]) {
  const requestHandlers = new Map<string, RequestHandler>()
  const stillHandlers = new Map<string, StillHandler>()
  const byIdentity = new Map(participants.map((p) => [p.identity, p]))
  const rpcCalls: Array<{ from: string; to: string }> = []

  function transportFor(identity: string): CardStillTransport {
    const self = byIdentity.get(identity)
    if (!self) throw new Error(`unknown participant ${identity}`)
    return {
      localIdentity: () => identity,
      localVideoTrack: (trackSid) =>
        (self.tracks?.[trackSid] as unknown as MediaStreamTrack) ?? null,
      remoteVideoTrack: (remote, trackSid) =>
        (byIdentity.get(remote)?.tracks?.[
          trackSid
        ] as unknown as MediaStreamTrack) ?? null,
      participantName: (remote) => byIdentity.get(remote)?.name ?? null,
      async sendRequest(destination, payload) {
        rpcCalls.push({ from: identity, to: destination })
        const handler = requestHandlers.get(destination)
        if (!handler) throw new Error('Method not supported at destination')
        await handler(identity, payload)
      },
      handleRequests(handler) {
        requestHandlers.set(identity, handler)
        return () => requestHandlers.delete(identity)
      },
      async sendStill(destination, requestId, blob) {
        stillHandlers.get(destination)?.(
          identity,
          requestId,
          Promise.resolve(blob),
        )
      },
      handleStills(handler) {
        stillHandlers.set(identity, handler)
        return () => stillHandlers.delete(identity)
      },
    }
  }

  return { transportFor, rpcCalls }
}

/** What a fake-encoded card still says about how it was made. */
export interface DecodedStill {
  /** `photo:<camera>` for a full-res capture, `frame:<camera>` for a grab. */
  source: string
  region: Rect
}

const encoded = new WeakMap<Blob, DecodedStill>()

interface FakeMediaOptions {
  photoSize?: { width: number; height: number }
  frameSize?: { width: number; height: number }
  /** Delay before a full-res capture completes, in ms. */
  photoDelayMs?: number
  failPhoto?: boolean
  failFrame?: boolean
  /** The received track never delivers a frame. */
  hangFrame?: boolean
}

/**
 * Media that "captures" a labelled image. `decodeStill` tells the source and
 * region of an encoded still, so tests can see which path produced it.
 */
export function createFakeMedia({
  photoSize = { width: 3840, height: 2160 },
  frameSize = { width: 640, height: 360 },
  photoDelayMs = 0,
  failPhoto = false,
  failFrame = false,
  hangFrame = false,
}: FakeMediaOptions = {}): CardStillMedia {
  const image = (
    kind: string,
    track: MediaStreamTrack,
    size: { width: number; height: number },
  ): CapturedImage => ({
    source: {
      label: `${kind}:${(track as unknown as FakeTrack).label}`,
    } as unknown as CanvasImageSource,
    frame: { x: 0, y: 0, ...size },
  })

  return {
    async captureStill(track) {
      if (photoDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, photoDelayMs))
      }
      if (failPhoto) throw new Error('capture failed')
      return image('photo', track, photoSize)
    },
    async grabFrame(track) {
      if (failFrame) throw new Error('grab failed')
      if (hangFrame) await new Promise<never>(() => {})
      return image('frame', track, frameSize)
    },
    async encodeRegion(captured, region) {
      const { label } = captured.source as unknown as { label: string }
      const blob = new Blob([], { type: 'image/jpeg' })
      encoded.set(blob, { source: label, region })
      return blob
    },
  }
}

export async function decodeStill(blob: Blob | null): Promise<DecodedStill> {
  if (!blob) throw new Error('expected a card still, got null')
  const decoded = encoded.get(blob)
  if (!decoded) throw new Error('blob was not encoded by createFakeMedia')
  return decoded
}

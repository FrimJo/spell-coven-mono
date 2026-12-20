import {
  createCardStillRequester,
  createCardStillResponder,
} from '@/lib/card-still/exchange'
import { describe, expect, it, vi } from 'vitest'

import { createFakeMedia, createFakeRoom, decodeStill } from './fakes'

const ALICE = { identity: 'alice', name: 'Alice' }
const BOB = {
  identity: 'bob',
  name: 'Bob',
  tracks: { TR_bob_cam: { label: 'bob-webcam' } },
}

describe('requestCardStill', () => {
  it("returns a region of the camera owner's full-resolution capture", async () => {
    const room = createFakeRoom([ALICE, BOB])
    createCardStillResponder({
      transport: room.transportFor('bob'),
      media: createFakeMedia({ photoSize: { width: 3840, height: 2160 } }),
      notifyCaptured: () => {},
    })
    const requester = createCardStillRequester({
      transport: room.transportFor('alice'),
      media: createFakeMedia(),
    })

    const still = await requester.requestCardStill({
      participantIdentity: 'bob',
      trackSid: 'TR_bob_cam',
      point: { x: 0.5, y: 0.5 },
    })

    expect(await decodeStill(still)).toEqual({
      source: 'photo:bob-webcam',
      region: { x: 1488, y: 648, width: 864, height: 864 },
    })
  })
})

const PHONE = {
  identity: 'phone-of-alice',
  name: 'Alice (phone)',
  tracks: { TR_phone_cam: { label: 'alice-phone' } },
}
const ALICE_WITH_CAMERA = {
  ...ALICE,
  tracks: { TR_alice_cam: { label: 'alice-webcam' } },
}
const CENTER = { x: 0.5, y: 0.5 }
// The fake received frame is 640×360, so a centered region is a 144px square.
const CENTER_OF_RECEIVED_FRAME = { x: 248, y: 108, width: 144, height: 144 }

describe('card still owner notification', () => {
  it('tells the camera owner who took the still', async () => {
    const room = createFakeRoom([ALICE, BOB])
    const notifications: string[] = []
    createCardStillResponder({
      transport: room.transportFor('bob'),
      media: createFakeMedia(),
      notifyCaptured: (name) => notifications.push(name),
    })
    const requester = createCardStillRequester({
      transport: room.transportFor('alice'),
      media: createFakeMedia(),
    })

    await requester.requestCardStill({
      participantIdentity: 'bob',
      trackSid: 'TR_bob_cam',
      point: CENTER,
    })

    expect(notifications).toEqual(['Alice'])
  })

  it('captures your own camera locally, without asking anyone or notifying', async () => {
    const room = createFakeRoom([ALICE_WITH_CAMERA, BOB])
    const notifications: string[] = []
    createCardStillResponder({
      transport: room.transportFor('alice'),
      media: createFakeMedia(),
      notifyCaptured: (name) => notifications.push(name),
    })
    const requester = createCardStillRequester({
      transport: room.transportFor('alice'),
      media: createFakeMedia(),
    })

    const still = await requester.requestCardStill({
      participantIdentity: 'alice',
      trackSid: 'TR_alice_cam',
      point: CENTER,
    })

    expect((await decodeStill(still)).source).toBe('photo:alice-webcam')
    expect(room.rpcCalls).toEqual([])
    expect(notifications).toEqual([])
  })

  it("doesn't notify when you request a still from your own paired phone", async () => {
    const room = createFakeRoom([ALICE, PHONE])
    const notifications: string[] = []
    createCardStillResponder({
      transport: room.transportFor('phone-of-alice'),
      media: createFakeMedia(),
      notifyCaptured: (name) => notifications.push(name),
      isOwnCaller: (caller) => caller === 'alice',
    })
    const requester = createCardStillRequester({
      transport: room.transportFor('alice'),
      media: createFakeMedia(),
    })

    const still = await requester.requestCardStill({
      participantIdentity: 'phone-of-alice',
      trackSid: 'TR_phone_cam',
      point: CENTER,
    })

    expect((await decodeStill(still)).source).toBe('photo:alice-phone')
    expect(notifications).toEqual([])
  })
})

describe('card still fallback to the received frame', () => {
  it("falls back right away when the owner can't answer", async () => {
    const room = createFakeRoom([ALICE, BOB])
    // Bob runs an old client: no responder registered.
    const requester = createCardStillRequester({
      transport: room.transportFor('alice'),
      media: createFakeMedia(),
    })

    const still = await requester.requestCardStill({
      participantIdentity: 'bob',
      trackSid: 'TR_bob_cam',
      point: CENTER,
    })

    expect(await decodeStill(still)).toEqual({
      source: 'frame:bob-webcam',
      region: CENTER_OF_RECEIVED_FRAME,
    })
  })

  it('falls back when the owner takes longer than 2 s', async () => {
    vi.useFakeTimers()
    try {
      const room = createFakeRoom([ALICE, BOB])
      createCardStillResponder({
        transport: room.transportFor('bob'),
        media: createFakeMedia({ photoDelayMs: 5_000 }),
        notifyCaptured: () => {},
      })
      const requester = createCardStillRequester({
        transport: room.transportFor('alice'),
        media: createFakeMedia(),
      })

      const pending = requester.requestCardStill({
        participantIdentity: 'bob',
        trackSid: 'TR_bob_cam',
        point: CENTER,
      })
      let settled = false
      void pending.then(() => (settled = true))

      await vi.advanceTimersByTimeAsync(1_900)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(200)

      expect((await decodeStill(await pending)).source).toBe('frame:bob-webcam')
    } finally {
      vi.useRealTimers()
    }
  })

  it("falls back when the owner's capture fails", async () => {
    const room = createFakeRoom([ALICE, BOB])
    createCardStillResponder({
      transport: room.transportFor('bob'),
      media: createFakeMedia({ failPhoto: true }),
      notifyCaptured: () => {},
    })
    const requester = createCardStillRequester({
      transport: room.transportFor('alice'),
      media: createFakeMedia(),
    })

    const still = await requester.requestCardStill({
      participantIdentity: 'bob',
      trackSid: 'TR_bob_cam',
      point: CENTER,
    })

    expect((await decodeStill(still)).source).toBe('frame:bob-webcam')
  })

  it('resolves null when neither the owner nor the received frame works', async () => {
    const room = createFakeRoom([ALICE, BOB])
    const requester = createCardStillRequester({
      transport: room.transportFor('alice'),
      media: createFakeMedia({ failFrame: true }),
    })

    await expect(
      requester.requestCardStill({
        participantIdentity: 'bob',
        trackSid: 'TR_bob_cam',
        point: CENTER,
      }),
    ).resolves.toBeNull()
  })

  it('resolves null when the received track never delivers a frame', async () => {
    vi.useFakeTimers()
    try {
      const room = createFakeRoom([ALICE, BOB])
      const requester = createCardStillRequester({
        transport: room.transportFor('alice'),
        media: createFakeMedia({ hangFrame: true }),
      })

      const pending = requester.requestCardStill({
        participantIdentity: 'bob',
        trackSid: 'TR_bob_cam',
        point: CENTER,
      })
      await vi.advanceTimersByTimeAsync(5_000)

      await expect(pending).resolves.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

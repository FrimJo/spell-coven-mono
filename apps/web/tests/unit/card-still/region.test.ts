import { cardStillRegion, videoFrameWithin } from '@/lib/card-still/region'
import { describe, expect, it } from 'vitest'

const hdFrame = { x: 0, y: 0, width: 1920, height: 1080 }

describe('cardStillRegion', () => {
  it('is a square of 2× the card height centered on the point', () => {
    // Card height is assumed to be 20% of the frame's short side (216px),
    // so the region is a 432px square.
    expect(cardStillRegion(hdFrame, { x: 0.5, y: 0.5 })).toEqual({
      x: 744,
      y: 324,
      width: 432,
      height: 432,
    })
  })

  it('shifts the region inside the frame near the top-left edge', () => {
    expect(cardStillRegion(hdFrame, { x: 0, y: 0 })).toEqual({
      x: 0,
      y: 0,
      width: 432,
      height: 432,
    })
  })

  it('shifts the region inside the frame near the bottom-right edge', () => {
    expect(cardStillRegion(hdFrame, { x: 1, y: 0.99 })).toEqual({
      x: 1488,
      y: 648,
      width: 432,
      height: 432,
    })
  })

  it('clamps points outside 0..1 to the frame', () => {
    expect(cardStillRegion(hdFrame, { x: -3, y: 7 })).toEqual({
      x: 0,
      y: 648,
      width: 432,
      height: 432,
    })
  })

  it('is offset by the frame origin', () => {
    const frame = { x: 100, y: 50, width: 1000, height: 500 }
    expect(cardStillRegion(frame, { x: 0.5, y: 0.5 })).toEqual({
      x: 500,
      y: 200,
      width: 200,
      height: 200,
    })
  })
})

describe('videoFrameWithin', () => {
  it('center-crops a 4:3 photo to the 16:9 field of view of the video', () => {
    expect(
      videoFrameWithin(
        { width: 4000, height: 3000 },
        { width: 1280, height: 720 },
      ),
    ).toEqual({ x: 0, y: 375, width: 4000, height: 2250 })
  })

  it('center-crops a wide photo to a 4:3 video', () => {
    expect(
      videoFrameWithin(
        { width: 1600, height: 900 },
        { width: 640, height: 480 },
      ),
    ).toEqual({ x: 200, y: 0, width: 1200, height: 900 })
  })

  it('uses the whole image when the aspect ratios match', () => {
    expect(
      videoFrameWithin(
        { width: 3840, height: 2160 },
        { width: 1280, height: 720 },
      ),
    ).toEqual({ x: 0, y: 0, width: 3840, height: 2160 })
  })

  it('uses the whole image when the video size is unknown', () => {
    expect(videoFrameWithin({ width: 4000, height: 3000 }, null)).toEqual({
      x: 0,
      y: 0,
      width: 4000,
      height: 3000,
    })
  })
})

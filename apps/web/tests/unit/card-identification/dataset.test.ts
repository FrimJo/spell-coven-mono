// @vitest-environment node
import {
  DatasetIntegrityError,
  loadDataset,
} from '@/lib/card-identification/dataset'
import { describe, expect, it } from 'vitest'

import {
  BLOB,
  CHANNEL_URL,
  createBlobStore,
  createMemoryCaches,
  createRelease,
} from './fakes'

describe('loadDataset', () => {
  it('follows the channel to the manifest and loads its artifacts', async () => {
    const store = createBlobStore()
    store.publish(createRelease('v0000000000000001'))

    const dataset = await loadDataset({
      channelUrl: CHANNEL_URL,
      fetch: store.fetch,
      caches: createMemoryCaches(),
    })

    expect(dataset.version).toBe('v0000000000000001')
    expect(dataset.count).toBe(3)
    expect(dataset.dimension).toBe(2)
    expect([...dataset.embeddings]).toEqual([127, 0, 0, 127, 90, 90])
    expect(dataset.norms[2]).toBeCloseTo(Math.SQRT2)
    expect([...dataset.identityIndexes]).toEqual([0, 1, 1])
    expect(dataset.metadata.identities.card_names).toEqual(['Card A', 'Card B'])
    expect(store.requests).toContain(
      `${BLOB}/datasets/v0000000000000001/embeddings.i8bin`,
    )
  })

  it('rejects an artifact whose bytes do not match the manifest hash', async () => {
    const store = createBlobStore()
    store.publish(createRelease('v0000000000000001'))
    store.tamper(`${BLOB}/datasets/v0000000000000001/embeddings.i8bin`)
    const caches = createMemoryCaches()

    await expect(
      loadDataset({ channelUrl: CHANNEL_URL, fetch: store.fetch, caches }),
    ).rejects.toBeInstanceOf(DatasetIntegrityError)
  })

  it('loads a second session from cache without artifact requests', async () => {
    const store = createBlobStore()
    store.publish(createRelease('v0000000000000001'))
    const caches = createMemoryCaches()
    await loadDataset({ channelUrl: CHANNEL_URL, fetch: store.fetch, caches })
    store.requests.length = 0

    const dataset = await loadDataset({
      channelUrl: CHANNEL_URL,
      fetch: store.fetch,
      caches,
    })

    expect(dataset.version).toBe('v0000000000000001')
    expect(store.requests).toEqual([CHANNEL_URL])
  })

  it('removes cached files of the previous release once a newer one loads', async () => {
    const store = createBlobStore()
    const caches = createMemoryCaches()
    store.publish(createRelease('v0000000000000001', 1))
    await loadDataset({ channelUrl: CHANNEL_URL, fetch: store.fetch, caches })
    store.publish(createRelease('v0000000000000002', -1))
    await loadDataset({ channelUrl: CHANNEL_URL, fetch: store.fetch, caches })

    // Rolling the channel back must download the old release again.
    store.publish(createRelease('v0000000000000001', 1))
    store.requests.length = 0
    await loadDataset({ channelUrl: CHANNEL_URL, fetch: store.fetch, caches })

    expect(store.requests).toContain(
      `${BLOB}/datasets/v0000000000000001/embeddings.i8bin`,
    )
    expect(store.requests).toContain(
      `${BLOB}/datasets/v0000000000000001/manifest.json`,
    )
  })
})

/**
 * Cross-runtime parity, the app-side twin of
 * packages/mtg-image-db/scripts/verify_browser_parity.mjs: the app's
 * preprocessing and embedding must reproduce the Python golden fixture, and
 * its search over the published latest-dev release must return the card.
 *
 * Downloads the model and the dataset; run with `bun run test:parity`.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { datasetChannelUrl } from '@/lib/card-identification/channel'
import { loadDataset } from '@/lib/card-identification/dataset'
import { createEmbedder } from '@/lib/card-identification/embedder'
import { preprocessImage } from '@/lib/card-identification/preprocess'
import { rankCandidates } from '@/lib/card-identification/search'
import { RawImage } from '@huggingface/transformers'
import { describe, expect, it } from 'vitest'

import { createMemoryCaches } from '../unit/card-identification/fakes'

const fixtures = resolve(import.meta.dirname, 'fixtures')
const sourceImage = resolve(
  import.meta.dirname,
  '../../../../packages/mtg-image-db/rvr-133-birds-of-paradise.png',
)

// Same tolerances as verify_browser_parity.mjs.
const MAX_PIXEL_DIFFERENCE = 1
const MIN_EMBEDDING_COSINE = 0.99

describe('card identification parity with the Python pipeline', () => {
  it('matches the golden fixture and finds the card', async () => {
    const dataset = await loadDataset({
      channelUrl: datasetChannelUrl('latest-dev'),
      caches: createMemoryCaches(),
    })
    const source = await RawImage.read(sourceImage)

    const pythonInput = (
      await RawImage.read(
        resolve(fixtures, 'birds-of-paradise.python-input.png'),
      )
    ).rgb()
    const appInput = preprocessImage(source, {
      targetSize: dataset.manifest.preprocessing.target_size,
      contrast: dataset.manifest.preprocessing.contrast,
    })
    let maxPixelDifference = 0
    for (let i = 0; i < pythonInput.data.length; i += 1) {
      maxPixelDifference = Math.max(
        maxPixelDifference,
        Math.abs(pythonInput.data[i]! - appInput.data[i]!),
      )
    }
    expect(maxPixelDifference).toBeLessThanOrEqual(MAX_PIXEL_DIFFERENCE)

    const expectedBytes = readFileSync(
      resolve(fixtures, 'birds-of-paradise.python-embedding.f32bin'),
    )
    const expected = new Float32Array(
      expectedBytes.buffer,
      expectedBytes.byteOffset,
      expectedBytes.byteLength / 4,
    )
    const embed = await createEmbedder(dataset.manifest)
    const actual = await embed(source)
    let dot = 0
    let expectedNorm = 0
    for (let i = 0; i < actual.length; i += 1) {
      dot += expected[i]! * actual[i]!
      expectedNorm += expected[i]! ** 2
    }
    expect(dot / Math.sqrt(expectedNorm)).toBeGreaterThanOrEqual(
      MIN_EMBEDDING_COSINE,
    )

    const [top] = rankCandidates(dataset, actual, 1)
    expect(top?.name).toBe('Birds of Paradise')
  }, 300_000)
})

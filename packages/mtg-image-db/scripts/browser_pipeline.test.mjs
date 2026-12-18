import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { RawImage } from '@huggingface/transformers'

import { preprocessImage, rankIdentities } from './browser_pipeline.mjs'

const fixtures = resolve(import.meta.dirname, '..', 'tests', 'fixtures')

test('browser preprocessing reproduces the Python/PIL pixels exactly', async () => {
  const input = await RawImage.read(resolve(fixtures, 'preprocess-input.png'))
  const expected = (
    await RawImage.read(resolve(fixtures, 'preprocess-expected.png'))
  ).rgb()
  const actual = preprocessImage(input, { targetSize: 224, contrast: 1.5 })
  assert.equal(actual.width, 224)
  assert.equal(actual.height, 224)
  assert.equal(actual.channels, 3)
  let differing = 0
  for (let i = 0; i < expected.data.length; i += 1)
    if (actual.data[i] !== expected.data[i]) differing += 1
  assert.equal(differing, 0)
})

test('identity ranking keeps each identity once, at its best printing score', () => {
  const scores = Float32Array.from([0.2, 0.9, 0.85, 0.1, 0.7])
  const identityIndexes = Int32Array.from([0, 1, 1, 2, 3])
  assert.deepEqual(rankIdentities(scores, identityIndexes, 4, 3), [
    { identityIndex: 1, score: scores[1] },
    { identityIndex: 3, score: scores[4] },
    { identityIndex: 0, score: scores[0] },
  ])
})

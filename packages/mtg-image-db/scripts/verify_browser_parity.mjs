#!/usr/bin/env node
/**
 * Cross-runtime parity: the browser pipeline (JS preprocessing + transformers.js)
 * must reproduce the Python preprocessing pixels and embedding for one card,
 * and its int8 search must return that card.
 *
 *   node scripts/verify_browser_parity.mjs <image> <fixture-dir> <index-dir> <expected card name>
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { RawImage } from '@huggingface/transformers'

import {
  createEmbedder,
  loadIndex,
  preprocessImage,
  rankIdentities,
  scoreQuery,
} from './browser_pipeline.mjs'

const [
  imageArg,
  fixtureArg = '.cache/browser-parity',
  indexArg = 'index_out',
  expectedName,
] = process.argv.slice(2)
if (!imageArg || !expectedName) {
  console.error(
    'Usage: verify_browser_parity.mjs <image> <fixture-dir> <index-dir> <expected card name>',
  )
  process.exit(2)
}
const fixtureDir = resolve(fixtureArg)
const index = loadIndex(resolve(indexArg))
const source = await RawImage.read(resolve(imageArg))

const pythonInput = (
  await RawImage.read(resolve(fixtureDir, 'input.png'))
).rgb()
const browserInput = preprocessImage(source, {
  targetSize: index.manifest.preprocessing.target_size,
  contrast: index.manifest.preprocessing.contrast,
})
let maxPixelDifference = 0
for (let i = 0; i < pythonInput.data.length; i += 1) {
  maxPixelDifference = Math.max(
    maxPixelDifference,
    Math.abs(pythonInput.data[i] - browserInput.data[i]),
  )
}
console.log(`Max preprocessing pixel difference: ${maxPixelDifference}`)
if (maxPixelDifference > 1)
  throw new Error('Browser preprocessing diverges from Python')

const expectedBytes = readFileSync(resolve(fixtureDir, 'expected.f32bin'))
const expected = new Float32Array(
  expectedBytes.buffer,
  expectedBytes.byteOffset,
  expectedBytes.byteLength / 4,
)
const actual = await (await createEmbedder(index.manifest))(source)
let dot = 0
let expectedNorm = 0
for (let i = 0; i < actual.length; i += 1) {
  dot += expected[i] * actual[i]
  expectedNorm += expected[i] ** 2
}
const cosine = dot / Math.sqrt(expectedNorm)
console.log(`Python/browser embedding cosine: ${cosine.toFixed(6)}`)
if (cosine < 0.99)
  throw new Error(`Parity threshold failed: ${cosine.toFixed(6)} < 0.99`)

const [top] = rankIdentities(
  scoreQuery(index, actual),
  index.identityIndexes,
  index.metadata.identities.ids.length,
  1,
)
const matchedName = index.metadata.identities.card_names[top.identityIndex]
console.log(`Browser int8 top-1: ${matchedName} (${top.score.toFixed(6)})`)
if (matchedName !== expectedName)
  throw new Error(
    `Browser top-1 identity mismatch: expected ${expectedName}, got ${matchedName}`,
  )

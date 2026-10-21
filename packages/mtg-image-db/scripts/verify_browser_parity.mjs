#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pipeline, RawImage } from '@huggingface/transformers'

const MODEL_ID = 'Xenova/clip-vit-base-patch32'
const MODEL_REVISION = 'd15189d7028b43f1d3e65039190477f6af591c2a'
const baseDir = resolve(process.argv[2] || '.cache/browser-parity')
const indexDir = resolve(process.argv[3] || 'index_out')
const expectedCardName = process.argv[4] || 'Birds of Paradise'
const expectedBytes = readFileSync(resolve(baseDir, 'expected.f32bin'))
const expected = new Float32Array(
  expectedBytes.buffer,
  expectedBytes.byteOffset,
  expectedBytes.byteLength / Float32Array.BYTES_PER_ELEMENT,
)
if (expected.length !== 512)
  throw new Error(`Expected 512 Python features, got ${expected.length}`)

const extractor = await pipeline('image-feature-extraction', MODEL_ID, {
  revision: MODEL_REVISION,
  dtype: 'fp32',
})
const image = await RawImage.read(resolve(baseDir, 'input.png'))
const output = await extractor(image)
const actual = output.data
if (actual.length !== 512)
  throw new Error(`Expected 512 browser features, got ${actual.length}`)

let dot = 0
let expectedNorm = 0
let actualNorm = 0
for (let index = 0; index < 512; index += 1) {
  dot += expected[index] * actual[index]
  expectedNorm += expected[index] ** 2
  actualNorm += actual[index] ** 2
}
const cosine = dot / Math.sqrt(expectedNorm * actualNorm)
console.log(`Python/browser embedding cosine: ${cosine.toFixed(6)}`)
if (cosine < 0.99)
  throw new Error(`Parity threshold failed: ${cosine.toFixed(6)} < 0.99`)

const manifest = JSON.parse(
  readFileSync(resolve(indexDir, 'manifest.json'), 'utf8'),
)
const metadata = JSON.parse(
  readFileSync(resolve(indexDir, manifest.artifacts.metadata.file), 'utf8'),
)
const embeddingBytes = readFileSync(
  resolve(indexDir, manifest.artifacts.embeddings.file),
)
const embeddings = new Int8Array(
  embeddingBytes.buffer,
  embeddingBytes.byteOffset,
  embeddingBytes.byteLength,
)
const normBytes = readFileSync(
  resolve(indexDir, manifest.artifacts.embedding_norms.file),
)
const normBuffer = normBytes.buffer.slice(
  normBytes.byteOffset,
  normBytes.byteOffset + normBytes.byteLength,
)
const rowNorms = new Float32Array(normBuffer)
const [rowCount, dimension] = manifest.embeddings.shape
let bestIndex = -1
let bestScore = -Infinity
for (let row = 0; row < rowCount; row += 1) {
  let rowDot = 0
  const offset = row * dimension
  for (let column = 0; column < dimension; column += 1) {
    rowDot += embeddings[offset + column] * actual[column]
  }
  const score = rowDot / (127 * rowNorms[row] * Math.sqrt(actualNorm))
  if (score > bestScore) {
    bestScore = score
    bestIndex = row
  }
}
const identityIndex = metadata.records.identity_indexes[bestIndex]
const matchedName = metadata.identities.card_names[identityIndex]
console.log(`Browser int8 top-1: ${matchedName} (${bestScore.toFixed(6)})`)
if (matchedName !== expectedCardName) {
  throw new Error(
    `Browser top-1 identity mismatch: expected ${expectedCardName}, got ${matchedName}`,
  )
}

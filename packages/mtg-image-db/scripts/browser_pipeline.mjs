/**
 * Reference browser pipeline for contract v2: the steps a browser client runs
 * to turn a camera crop into ranked Oracle identities. The benchmark gate and
 * the parity check run this code, so what is measured is what ships.
 *
 * preprocessImage reproduces preprocessing.py (Pillow 10) bit for bit:
 * RGB, ImageEnhance.Contrast, contain in a black square, bicubic resize.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pipeline, RawImage } from '@huggingface/transformers'

// ---------------------------------------------------------------- preprocessing

function toRgb(image) {
  if (image.channels === 3) return image.data
  const rgb = new Uint8ClampedArray(image.width * image.height * 3)
  for (let pixel = 0, source = 0; pixel < rgb.length; pixel += 3) {
    if (image.channels <= 2) {
      // Grey, or grey + alpha: Pillow copies grey to R, G and B and drops alpha.
      rgb[pixel] = rgb[pixel + 1] = rgb[pixel + 2] = image.data[source]
    } else {
      // Pillow's RGBA -> RGB drops alpha without compositing.
      rgb[pixel] = image.data[source]
      rgb[pixel + 1] = image.data[source + 1]
      rgb[pixel + 2] = image.data[source + 2]
    }
    source += image.channels
  }
  return rgb
}

/** ImageEnhance.Contrast: blend towards the mean of Pillow's "L" conversion. */
function enhanceContrast(rgb, factor) {
  if (factor === 1) return rgb
  let sum = 0
  for (let i = 0; i < rgb.length; i += 3) {
    sum +=
      (rgb[i] * 19595 + rgb[i + 1] * 38470 + rgb[i + 2] * 7471 + 0x8000) >> 16
  }
  const mean = Math.trunc(sum / (rgb.length / 3) + 0.5)
  const out = new Uint8ClampedArray(rgb.length)
  for (let i = 0; i < rgb.length; i += 1) {
    const value = Math.fround(mean + Math.fround(factor) * (rgb[i] - mean))
    out[i] = value <= 0 ? 0 : value >= 255 ? 255 : Math.trunc(value)
  }
  return out
}

function containInBlackSquare(rgb, width, height) {
  const side = Math.max(width, height)
  const out = new Uint8ClampedArray(side * side * 3)
  const left = Math.floor((side - width) / 2)
  const top = Math.floor((side - height) / 2)
  for (let y = 0; y < height; y += 1) {
    out.set(
      rgb.subarray(y * width * 3, (y + 1) * width * 3),
      ((y + top) * side + left) * 3,
    )
  }
  return { data: out, side }
}

const PRECISION_BITS = 32 - 8 - 2

function bicubicFilter(x) {
  const a = -0.5
  x = Math.abs(x)
  if (x < 1) return ((a + 2) * x - (a + 3)) * x * x + 1
  if (x < 2) return (((x - 5) * x + 8) * x - 4) * a
  return 0
}

/** Pillow's precompute_coeffs + normalize_coeffs_8bpc for one axis. */
function resampleCoefficients(inSize, outSize) {
  const scale = inSize / outSize
  const filterScale = Math.max(scale, 1)
  const support = 2 * filterScale
  const kernelSize = Math.ceil(support) * 2 + 1
  const bounds = new Int32Array(outSize * 2)
  const weights = new Float64Array(outSize * kernelSize)
  for (let xx = 0; xx < outSize; xx += 1) {
    const center = (xx + 0.5) * scale
    const inverseScale = 1 / filterScale
    const xmin = Math.max(Math.trunc(center - support + 0.5), 0)
    const xmax = Math.min(Math.trunc(center + support + 0.5), inSize) - xmin
    let total = 0
    const raw = []
    for (let x = 0; x < xmax; x += 1) {
      const weight = bicubicFilter((x + xmin - center + 0.5) * inverseScale)
      raw.push(weight)
      total += weight
    }
    for (let x = 0; x < xmax; x += 1) {
      const weight = total === 0 ? raw[x] : raw[x] / total
      const fixed = weight * (1 << PRECISION_BITS)
      weights[xx * kernelSize + x] = Math.trunc(
        weight < 0 ? fixed - 0.5 : fixed + 0.5,
      )
    }
    bounds[xx * 2] = xmin
    bounds[xx * 2 + 1] = xmax
  }
  return { bounds, weights, kernelSize }
}

function clip8(sum) {
  const value = Math.floor(sum / 2 ** PRECISION_BITS)
  return value < 0 ? 0 : value > 255 ? 255 : value
}

function resampleHorizontal(input, width, height, outWidth, coefficients) {
  const { bounds, weights, kernelSize } = coefficients
  const out = new Uint8ClampedArray(outWidth * height * 3)
  for (let y = 0; y < height; y += 1) {
    for (let xx = 0; xx < outWidth; xx += 1) {
      const xmin = bounds[xx * 2]
      const xmax = bounds[xx * 2 + 1]
      for (let channel = 0; channel < 3; channel += 1) {
        let sum = 1 << (PRECISION_BITS - 1)
        for (let x = 0; x < xmax; x += 1) {
          sum +=
            input[(y * width + x + xmin) * 3 + channel] *
            weights[xx * kernelSize + x]
        }
        out[(y * outWidth + xx) * 3 + channel] = clip8(sum)
      }
    }
  }
  return out
}

function resampleVertical(input, width, outHeight, coefficients) {
  const { bounds, weights, kernelSize } = coefficients
  const out = new Uint8ClampedArray(width * outHeight * 3)
  for (let yy = 0; yy < outHeight; yy += 1) {
    const ymin = bounds[yy * 2]
    const ymax = bounds[yy * 2 + 1]
    for (let x = 0; x < width; x += 1) {
      for (let channel = 0; channel < 3; channel += 1) {
        let sum = 1 << (PRECISION_BITS - 1)
        for (let y = 0; y < ymax; y += 1) {
          sum +=
            input[((y + ymin) * width + x) * 3 + channel] *
            weights[yy * kernelSize + y]
        }
        out[(yy * width + x) * 3 + channel] = clip8(sum)
      }
    }
  }
  return out
}

/** RawImage -> 224x224 RGB RawImage, matching preprocessing.preprocess_image. */
export function preprocessImage(image, { targetSize, contrast }) {
  const rgb = enhanceContrast(toRgb(image), contrast)
  const { data, side } = containInBlackSquare(rgb, image.width, image.height)
  if (side === targetSize) return new RawImage(data, side, side, 3)
  const coefficients = resampleCoefficients(side, targetSize)
  const horizontal = resampleHorizontal(
    data,
    side,
    side,
    targetSize,
    coefficients,
  )
  const resized = resampleVertical(
    horizontal,
    targetSize,
    targetSize,
    coefficients,
  )
  return new RawImage(resized, targetSize, targetSize, 3)
}

// ---------------------------------------------------------------- embedding

export async function createEmbedder(manifest) {
  const extractor = await pipeline(
    'image-feature-extraction',
    manifest.model.browser_model_id,
    {
      revision: manifest.model.browser_model_revision,
      dtype: manifest.model.browser_model_dtype,
    },
  )
  const options = {
    targetSize: manifest.preprocessing.target_size,
    contrast: manifest.preprocessing.contrast,
  }
  return async function embed(image) {
    const output = await extractor(preprocessImage(image, options))
    const vector = Float32Array.from(output.data)
    let norm = 0
    for (const value of vector) norm += value * value
    norm = Math.sqrt(norm)
    for (let i = 0; i < vector.length; i += 1) vector[i] /= norm
    return vector
  }
}

// ---------------------------------------------------------------- search

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Load and hash-check the v2 artifacts in a directory. */
export function loadIndex(directory) {
  const manifestBytes = readFileSync(resolve(directory, 'manifest.json'))
  const manifest = JSON.parse(manifestBytes.toString('utf8'))
  if (manifest.schema_version !== 2)
    throw new Error('Unsupported manifest schema')
  const read = (key) => {
    const descriptor = manifest.artifacts[key]
    const bytes = readFileSync(resolve(directory, descriptor.file))
    if (
      bytes.length !== descriptor.bytes ||
      sha256(bytes) !== descriptor.sha256
    )
      throw new Error(`Artifact does not match manifest: ${descriptor.file}`)
    return bytes
  }
  const embeddingBytes = read('embeddings')
  const normBytes = read('embedding_norms')
  const metadata = JSON.parse(read('metadata').toString('utf8'))
  const [count, dimension] = manifest.embeddings.shape
  return {
    manifest,
    manifestSha256: sha256(manifestBytes),
    metadata,
    count,
    dimension,
    scale: manifest.embeddings.scale_factor,
    embeddings: new Int8Array(
      embeddingBytes.buffer,
      embeddingBytes.byteOffset,
      count * dimension,
    ),
    norms: new Float32Array(
      normBytes.buffer.slice(
        normBytes.byteOffset,
        normBytes.byteOffset + normBytes.byteLength,
      ),
    ),
    identityIndexes: Int32Array.from(metadata.records.identity_indexes),
  }
}

/** Cosine similarity of a unit query against every dequantized row. */
export function scoreQuery(index, query) {
  const { count, dimension, embeddings, norms, scale } = index
  const scores = new Float32Array(count)
  for (let row = 0; row < count; row += 1) {
    let dot = 0
    const offset = row * dimension
    for (let column = 0; column < dimension; column += 1) {
      dot += embeddings[offset + column] * query[column]
    }
    scores[row] = dot / (scale * norms[row])
  }
  return scores
}

/** Best score per identity, highest first, at most k identities. */
export function rankIdentities(scores, identityIndexes, identityCount, k) {
  const best = new Float32Array(identityCount).fill(-Infinity)
  for (let row = 0; row < scores.length; row += 1) {
    const identity = identityIndexes[row]
    if (scores[row] > best[identity]) best[identity] = scores[row]
  }
  const ranked = []
  for (let identity = 0; identity < identityCount; identity += 1) {
    if (best[identity] === -Infinity) continue
    ranked.push({ identityIndex: identity, score: best[identity] })
  }
  ranked.sort((left, right) => right.score - left.score)
  return ranked.slice(0, k)
}

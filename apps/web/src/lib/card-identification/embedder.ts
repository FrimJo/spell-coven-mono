/**
 * CLIP image embedder via transformers.js, configured from the dataset
 * manifest exactly as packages/mtg-image-db/scripts/browser_pipeline.mjs
 * createEmbedder does. Model weights live in transformers.js's own cache.
 */
import type { ProgressInfo } from '@huggingface/transformers'
import { env, pipeline, RawImage } from '@huggingface/transformers'

import type { DatasetManifest } from './dataset'
import type { Pixels } from './preprocess'
import { preprocessImage } from './preprocess'

export type Embed = (image: Pixels) => Promise<Float32Array>

export interface CreateEmbedderOptions {
  /** Bytes of model files downloaded so far out of the total announced. */
  onProgress?: (loaded: number, total: number) => void
}

export async function createEmbedder(
  manifest: DatasetManifest,
  { onProgress }: CreateEmbedderOptions = {},
): Promise<Embed> {
  // Only fetch from the Hub; never probe the app's origin for /models/.
  env.allowLocalModels = false

  const files = new Map<string, { loaded: number; total: number }>()
  const progressCallback = (info: ProgressInfo) => {
    if (info.status !== 'progress') return
    files.set(info.file, { loaded: info.loaded, total: info.total })
    let loaded = 0
    let total = 0
    for (const file of files.values()) {
      loaded += file.loaded
      total += file.total
    }
    onProgress?.(loaded, total)
  }

  const extractor = await pipeline(
    'image-feature-extraction',
    manifest.model.browser_model_id,
    {
      revision: manifest.model.browser_model_revision,
      dtype: manifest.model.browser_model_dtype as 'fp32',
      progress_callback: progressCallback,
    },
  )
  const options = {
    targetSize: manifest.preprocessing.target_size,
    contrast: manifest.preprocessing.contrast,
  }

  return async function embed(image) {
    const input = preprocessImage(image, options)
    const output = await extractor(
      new RawImage(input.data, input.width, input.height, 3),
    )
    const vector = Float32Array.from(output.data as Float32Array)
    let norm = 0
    for (const value of vector) norm += value * value
    norm = Math.sqrt(norm)
    return vector.map((value) => value / norm)
  }
}

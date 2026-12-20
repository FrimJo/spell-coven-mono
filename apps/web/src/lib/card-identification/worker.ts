/**
 * Web Worker that owns the dataset and the model. Loads both on the first
 * request (retrying on the next request if loading fails), then answers
 * identify requests with the top candidates by Oracle identity.
 */
import type { CardCrop, WorkerRequest, WorkerResponse } from './identifier'
import type { Pixels } from './preprocess'
import { channelForEnvironment, datasetChannelUrl } from './channel'
import { loadDataset } from './dataset'
import { createEmbedder } from './embedder'
import { CANDIDATE_COUNT } from './identifier'
import { rankCandidates } from './search'

const scope = globalThis as unknown as {
  postMessage(message: WorkerResponse): void
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null
}

const post = (message: WorkerResponse) => scope.postMessage(message)

const channelUrl = datasetChannelUrl(
  channelForEnvironment(
    typeof __VERCEL_ENV__ === 'undefined' ? null : __VERCEL_ENV__,
    import.meta.env.PROD,
  ),
)

let matcher: ReturnType<typeof loadMatcher> | null = null

async function loadMatcher() {
  const bytes = {
    dataset: { loaded: 0, total: 0 },
    model: { loaded: 0, total: 0 },
  }
  // Totals grow as files announce their sizes; never let progress go back.
  let progress = 0
  const report = (part: keyof typeof bytes, loaded: number, total: number) => {
    bytes[part] = { loaded, total }
    const all = bytes.dataset.total + bytes.model.total
    const done = bytes.dataset.loaded + bytes.model.loaded
    progress = Math.max(progress, all === 0 ? 0 : done / all)
    post({ type: 'status', status: { state: 'loading', progress } })
  }
  const dataset = await loadDataset({
    channelUrl,
    onProgress: (loaded, total) => report('dataset', loaded, total),
  })
  const embed = await createEmbedder(dataset.manifest, {
    onProgress: (loaded, total) => report('model', loaded, total),
  })
  post({ type: 'status', status: { state: 'ready' } })
  return { dataset, embed }
}

function toPixels(image: CardCrop): Pixels {
  if (image instanceof ImageBitmap) {
    const canvas = new OffscreenCanvas(image.width, image.height)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('OffscreenCanvas 2D context is unavailable')
    context.drawImage(image, 0, 0)
    // This is the worker's own copy of the bitmap; free it now.
    image.close()
    image = context.getImageData(0, 0, canvas.width, canvas.height)
  }
  return {
    data: image.data,
    width: image.width,
    height: image.height,
    channels: 4,
  }
}

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

scope.onmessage = async ({ data: request }) => {
  if (request.type !== 'identify') return
  if (!matcher) {
    matcher = loadMatcher()
    matcher.catch((error: unknown) => {
      matcher = null
      post({
        type: 'status',
        status: { state: 'error', error: errorMessage(error) },
      })
    })
  }
  try {
    const { dataset, embed } = await matcher
    const query = await embed(toPixels(request.image))
    post({
      type: 'result',
      requestId: request.requestId,
      candidates: rankCandidates(dataset, query, CANDIDATE_COUNT),
    })
  } catch (error) {
    post({
      type: 'failure',
      requestId: request.requestId,
      error: errorMessage(error),
    })
  }
}

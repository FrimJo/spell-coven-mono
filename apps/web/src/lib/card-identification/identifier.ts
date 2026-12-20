/**
 * Main-thread side of card identification. All loading and inference run in
 * a Web Worker that is created on the first identification, so nothing is
 * downloaded until a player asks for a card.
 */
import type { CardCandidate } from './search'

export type { CardCandidate } from './search'

/**
 * Below this top-1 score the result is "not sure": show suggestions rather
 * than a single answer. Placeholder until the webcam benchmark calibrates it.
 */
export const NOT_SURE_SCORE_THRESHOLD = 0.8

/** Candidates returned per identification, one per Oracle identity. */
export const CANDIDATE_COUNT = 5

export type CardIdentifierStatus =
  | { state: 'idle' }
  /** progress is 0..1 over the dataset and model downloads. */
  | { state: 'loading'; progress: number }
  | { state: 'ready' }
  | { state: 'error'; error: string }

export type CardCrop = ImageBitmap | ImageData

export interface CardIdentification {
  /** Best first; at most CANDIDATE_COUNT. */
  candidates: CardCandidate[]
}

export type WorkerRequest = {
  type: 'identify'
  requestId: number
  image: CardCrop
}

export type WorkerResponse =
  | { type: 'status'; status: CardIdentifierStatus }
  | { type: 'result'; requestId: number; candidates: CardCandidate[] }
  | { type: 'failure'; requestId: number; error: string }

export interface CardIdentifier {
  identifyCard(crop: CardCrop): Promise<CardIdentification>
  getStatus(): CardIdentifierStatus
  /** For useSyncExternalStore: listener runs whenever getStatus changes. */
  subscribe(listener: () => void): () => void
}

export function createCardIdentifier({
  createWorker,
}: {
  createWorker: () => Worker
}): CardIdentifier {
  let worker: Worker | null = null
  let status: CardIdentifierStatus = { state: 'idle' }
  let nextRequestId = 0
  const listeners = new Set<() => void>()
  const pending = new Map<
    number,
    {
      resolve: (value: CardIdentification) => void
      reject: (error: Error) => void
    }
  >()

  const setStatus = (next: CardIdentifierStatus) => {
    status = next
    for (const listener of listeners) listener()
  }

  const handleMessage = ({ data }: MessageEvent<WorkerResponse>) => {
    if (data.type === 'status') {
      setStatus(data.status)
      return
    }
    const request = pending.get(data.requestId)
    if (!request) return
    pending.delete(data.requestId)
    if (data.type === 'result') request.resolve({ candidates: data.candidates })
    else request.reject(new Error(data.error))
  }

  // A worker that dies (script failed to load, uncaught error) answers no one:
  // fail what is pending and start a new worker on the next request.
  const handleCrash = (event: ErrorEvent) => {
    event.preventDefault()
    const error = event.message || 'Card identification worker crashed'
    worker?.terminate()
    worker = null
    for (const request of pending.values()) request.reject(new Error(error))
    pending.clear()
    setStatus({ state: 'error', error })
  }

  return {
    identifyCard(crop) {
      if (!worker) {
        worker = createWorker()
        worker.onmessage = handleMessage
        worker.onerror = handleCrash
      }
      // The worker retries a failed load on the next request.
      if (status.state === 'idle' || status.state === 'error')
        setStatus({ state: 'loading', progress: 0 })
      const requestId = nextRequestId++
      const result = new Promise<CardIdentification>((resolve, reject) => {
        pending.set(requestId, { resolve, reject })
      })
      worker.postMessage({
        type: 'identify',
        requestId,
        image: crop,
      } satisfies WorkerRequest)
      return result
    },
    getStatus: () => status,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

import type {
  CardIdentifierStatus,
  WorkerRequest,
  WorkerResponse,
} from '@/lib/card-identification/identifier'
import { createCardIdentifier } from '@/lib/card-identification/identifier'
import { describe, expect, it } from 'vitest'

/** Stands in for the Web Worker: records requests, replies on demand. */
function createFakeWorker() {
  const posted: WorkerRequest[] = []
  let onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null = null
  const worker = {
    postMessage: (message: WorkerRequest) => posted.push(message),
    set onmessage(handler: typeof onmessage) {
      onmessage = handler
    },
    get onmessage() {
      return onmessage
    },
    terminate: () => {},
  }
  const reply = (message: WorkerResponse) =>
    onmessage?.(new MessageEvent('message', { data: message }))
  return { worker: worker as unknown as Worker, posted, reply }
}

// jsdom has no ImageData; the identifier only passes the crop through.
const crop = () =>
  ({ width: 2, height: 3, data: new Uint8ClampedArray(24) }) as ImageData

const candidate = {
  identityId: 'identity-a',
  scryfallId: 'print-a',
  name: 'Birds of Paradise',
  score: 0.93,
}

describe('createCardIdentifier', () => {
  it('starts no worker until the first identification', () => {
    let created = 0
    const identifier = createCardIdentifier({
      createWorker: () => {
        created += 1
        return createFakeWorker().worker
      },
    })

    expect(created).toBe(0)
    expect(identifier.getStatus()).toEqual({ state: 'idle' })
  })

  it('identifies a crop in the worker and reports loading progress', async () => {
    const fake = createFakeWorker()
    const identifier = createCardIdentifier({ createWorker: () => fake.worker })
    const statuses: CardIdentifierStatus[] = []
    identifier.subscribe(() => statuses.push(identifier.getStatus()))

    const image = crop()
    const result = identifier.identifyCard(image)
    const [request] = fake.posted
    expect(request).toMatchObject({ type: 'identify', image })

    fake.reply({ type: 'status', status: { state: 'loading', progress: 0.5 } })
    fake.reply({ type: 'status', status: { state: 'ready' } })
    fake.reply({
      type: 'result',
      requestId: request!.requestId,
      candidates: [candidate],
    })

    await expect(result).resolves.toEqual({ candidates: [candidate] })
    expect(statuses).toEqual([
      { state: 'loading', progress: 0 },
      { state: 'loading', progress: 0.5 },
      { state: 'ready' },
    ])
  })

  it('surfaces a load failure as an error state and a rejected identification', async () => {
    const fake = createFakeWorker()
    const identifier = createCardIdentifier({ createWorker: () => fake.worker })

    const result = identifier.identifyCard(crop())
    const [request] = fake.posted
    fake.reply({
      type: 'status',
      status: {
        state: 'error',
        error: 'Dataset file does not match its published hash',
      },
    })
    fake.reply({
      type: 'failure',
      requestId: request!.requestId,
      error: 'Dataset file does not match its published hash',
    })

    await expect(result).rejects.toThrow('does not match its published hash')
    expect(identifier.getStatus()).toEqual({
      state: 'error',
      error: 'Dataset file does not match its published hash',
    })
  })
})

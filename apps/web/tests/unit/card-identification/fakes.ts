import { createHash } from 'node:crypto'

export const sha256 = (bytes: Uint8Array | string) =>
  createHash('sha256').update(bytes).digest('hex')

/** In-memory stand-in for the browser Cache API. */
export function createMemoryCaches(): CacheStorage {
  const stores = new Map<string, Map<string, Uint8Array>>()
  const open = async (name: string): Promise<Cache> => {
    let store = stores.get(name)
    if (!store) {
      store = new Map()
      stores.set(name, store)
    }
    const entries = store
    const urlOf = (request: RequestInfo | URL) =>
      typeof request === 'string'
        ? request
        : request instanceof URL
          ? request.href
          : request.url
    const cache = {
      match: async (request: RequestInfo | URL) => {
        const bytes = entries.get(urlOf(request))
        return bytes ? new Response(bytes.slice()) : undefined
      },
      put: async (request: RequestInfo | URL, response: Response) => {
        entries.set(
          urlOf(request),
          new Uint8Array(await response.arrayBuffer()),
        )
      },
      delete: async (request: RequestInfo | URL) =>
        entries.delete(urlOf(request)),
      keys: async () => [...entries.keys()].map((url) => new Request(url)),
    }
    return cache as unknown as Cache
  }
  return {
    open,
    has: async (name: string) => stores.has(name),
    delete: async (name: string) => stores.delete(name),
    keys: async () => [...stores.keys()],
    match: async () => undefined,
  } as unknown as CacheStorage
}

export interface FakeRelease {
  version: string
  files: Record<string, Uint8Array>
  manifest: Record<string, unknown>
  manifestBytes: string
}

const encoder = new TextEncoder()

/** A tiny but well-formed v2 release: 3 rows of dimension 2, 2 identities. */
export function createRelease(version: string, seed = 1): FakeRelease {
  const embeddings = new Int8Array([127, 0, 0, 127, 90 * seed, 90])
  const norms = new Float32Array([1, 1, Math.SQRT2])
  const metadata = {
    schema_version: 2,
    count: 3,
    identities: {
      ids: ['identity-a', 'identity-b'],
      card_names: ['Card A', 'Card B'],
    },
    records: {
      identity_indexes: [0, 1, 1],
      scryfall_ids: ['print-a', 'print-b1', 'print-b2'],
      face_names: ['Card A', 'Card B', 'Card B'],
      face_indexes: [0, 0, 0],
      image_versions: [1, 2, 3],
    },
  }
  const files: Record<string, Uint8Array> = {
    'embeddings.i8bin': new Uint8Array(embeddings.buffer),
    'embedding_norms.f32bin': new Uint8Array(norms.buffer),
    'metadata.json': encoder.encode(JSON.stringify(metadata)),
  }
  const descriptor = (file: string) => ({
    file,
    bytes: files[file]!.byteLength,
    sha256: sha256(files[file]!),
  })
  const manifest = {
    schema_version: 2,
    dataset_id: `dataset-${version}`,
    artifacts: {
      embeddings: descriptor('embeddings.i8bin'),
      embedding_norms: descriptor('embedding_norms.f32bin'),
      metadata: descriptor('metadata.json'),
    },
    embeddings: { dtype: 'int8', scale_factor: 127, shape: [3, 2] },
    model: {
      browser_model_id: 'Xenova/clip-vit-base-patch32',
      browser_model_revision: 'rev',
      browser_model_dtype: 'fp32',
    },
    preprocessing: { target_size: 224, contrast: 1.5 },
  }
  return { version, files, manifest, manifestBytes: JSON.stringify(manifest) }
}

export const BLOB = 'https://blob.test'
export const CHANNEL_URL = `${BLOB}/channels/latest-dev.json`

/** A fake Blob store serving one channel pointer and any number of releases. */
export function createBlobStore() {
  const objects = new Map<string, Uint8Array>()
  const requests: string[] = []
  const publish = (release: FakeRelease) => {
    const base = `${BLOB}/datasets/${release.version}`
    for (const [name, bytes] of Object.entries(release.files))
      objects.set(`${base}/${name}`, bytes)
    objects.set(`${base}/manifest.json`, encoder.encode(release.manifestBytes))
    objects.set(
      CHANNEL_URL,
      encoder.encode(
        JSON.stringify({
          schemaVersion: 1,
          datasetVersion: release.version,
          datasetId: release.manifest.dataset_id,
          manifestUrl: `${base}/manifest.json`,
          manifestSha256: sha256(release.manifestBytes),
        }),
      ),
    )
  }
  const tamper = (url: string) => {
    const bytes = objects.get(url)!.slice()
    bytes[0] = bytes[0]! ^ 0xff
    objects.set(url, bytes)
  }
  const fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    requests.push(url)
    const bytes = objects.get(url)
    return bytes
      ? new Response(bytes.slice())
      : new Response('not found', { status: 404 })
  }) as typeof globalThis.fetch
  return { publish, tamper, fetch, requests }
}

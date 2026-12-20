/**
 * Loads a card-image dataset release (browser contract v2) from its channel:
 * channel pointer -> manifest -> artifacts. Every file is checked against the
 * SHA-256 it is published under and kept in the Cache API keyed by that hash,
 * so a later session downloads nothing but the channel pointer.
 */

const CACHE_NAME = 'card-identification-dataset'
// Cache API keys must be URLs; this host never resolves.
const cacheKey = (sha256: string) =>
  `https://card-dataset.invalid/sha256/${sha256}`

interface ChannelPointer {
  schemaVersion: 1
  datasetVersion: string
  datasetId: string
  manifestUrl: string
  manifestSha256: string
}

interface ArtifactDescriptor {
  file: string
  bytes: number
  sha256: string
}

export interface DatasetManifest {
  schema_version: 2
  dataset_id: string
  artifacts: Record<
    'embeddings' | 'embedding_norms' | 'metadata',
    ArtifactDescriptor
  >
  embeddings: { scale_factor: number; shape: [number, number] }
  model: {
    browser_model_id: string
    browser_model_revision: string
    browser_model_dtype: string
  }
  preprocessing: { target_size: number; contrast: number }
}

export interface DatasetMetadata {
  identities: { ids: string[]; card_names: string[] }
  records: {
    identity_indexes: number[]
    scryfall_ids: string[]
    face_names: string[]
  }
}

export interface Dataset {
  version: string
  manifest: DatasetManifest
  metadata: DatasetMetadata
  count: number
  dimension: number
  scale: number
  embeddings: Int8Array
  norms: Float32Array
  identityIndexes: Int32Array
}

export class DatasetIntegrityError extends Error {
  override name = 'DatasetIntegrityError'
}

export interface LoadDatasetOptions {
  channelUrl: string
  fetch?: typeof globalThis.fetch
  caches?: CacheStorage
  /** Bytes of artifacts obtained so far (from cache or network) out of the total. */
  onProgress?: (loaded: number, total: number) => void
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}

async function download(
  fetchImpl: typeof globalThis.fetch,
  url: string,
): Promise<ArrayBuffer> {
  const response = await fetchImpl(url)
  if (!response.ok)
    throw new Error(`Failed to download ${url}: HTTP ${response.status}`)
  return response.arrayBuffer()
}

export async function loadDataset({
  channelUrl,
  fetch: fetchImpl = globalThis.fetch.bind(globalThis),
  caches: cacheStorage = globalThis.caches,
  onProgress,
}: LoadDatasetOptions): Promise<Dataset> {
  // The pointer is mutable (60 s max-age); always ask the network.
  const pointerResponse = await fetchImpl(channelUrl, { cache: 'no-cache' })
  if (!pointerResponse.ok)
    throw new Error(
      `Failed to read dataset channel ${channelUrl}: HTTP ${pointerResponse.status}`,
    )
  const pointer = (await pointerResponse.json()) as ChannelPointer
  if (pointer.schemaVersion !== 1)
    throw new Error('Unsupported dataset channel schema')

  const cache = await cacheStorage.open(CACHE_NAME)

  /** Cached bytes for a hash, or downloaded and verified ones. */
  async function obtain(
    url: string,
    sha256: string,
    bytes?: number,
  ): Promise<ArrayBuffer> {
    const key = cacheKey(sha256)
    const cached = await cache.match(key)
    if (cached) {
      const buffer = await cached.arrayBuffer()
      if ((await sha256Hex(buffer)) === sha256) return buffer
      await cache.delete(key) // Corrupted on disk; fetch a fresh copy.
    }
    const buffer = await download(fetchImpl, url)
    if (
      (bytes !== undefined && buffer.byteLength !== bytes) ||
      (await sha256Hex(buffer)) !== sha256
    )
      throw new DatasetIntegrityError(
        `Dataset file does not match its published hash: ${url}`,
      )
    await cache.put(key, new Response(buffer))
    return buffer
  }

  const manifestBuffer = await obtain(
    pointer.manifestUrl,
    pointer.manifestSha256,
  )
  const manifest = JSON.parse(
    new TextDecoder().decode(manifestBuffer),
  ) as DatasetManifest
  if (manifest.schema_version !== 2)
    throw new Error('Unsupported dataset manifest schema')

  const descriptors = [
    manifest.artifacts.embeddings,
    manifest.artifacts.embedding_norms,
    manifest.artifacts.metadata,
  ]
  const total = descriptors.reduce((sum, d) => sum + d.bytes, 0)
  let loaded = 0
  onProgress?.(loaded, total)
  const obtainArtifact = async (descriptor: ArtifactDescriptor) => {
    const buffer = await obtain(
      new URL(descriptor.file, pointer.manifestUrl).href,
      descriptor.sha256,
      descriptor.bytes,
    )
    loaded += descriptor.bytes
    onProgress?.(loaded, total)
    return buffer
  }
  const [embeddingBuffer, normBuffer, metadataBuffer] = await Promise.all([
    obtainArtifact(manifest.artifacts.embeddings),
    obtainArtifact(manifest.artifacts.embedding_norms),
    obtainArtifact(manifest.artifacts.metadata),
  ])

  // This release is complete and verified: drop every file it does not use.
  const keep = new Set(
    [pointer.manifestSha256, ...descriptors.map((d) => d.sha256)].map(cacheKey),
  )
  for (const request of await cache.keys()) {
    if (!keep.has(request.url)) await cache.delete(request)
  }

  const metadata = JSON.parse(
    new TextDecoder().decode(metadataBuffer),
  ) as DatasetMetadata
  const [count, dimension] = manifest.embeddings.shape
  return {
    version: pointer.datasetVersion,
    manifest,
    metadata,
    count,
    dimension,
    scale: manifest.embeddings.scale_factor,
    embeddings: new Int8Array(embeddingBuffer, 0, count * dimension),
    norms: new Float32Array(normBuffer, 0, count),
    identityIndexes: Int32Array.from(metadata.records.identity_indexes),
  }
}

#!/usr/bin/env node
/**
 * Publish a validated, benchmarked dataset to Vercel Blob, or point a channel
 * at an already published one.
 *
 *   publish: node scripts/deploy_to_blob.mjs --channel latest-dev [--input-dir index_out] [--dry-run]
 *   promote: node scripts/deploy_to_blob.mjs --channel latest-prod --promote v0123456789abcdef
 *
 * Snapshots live at datasets/<version>/ where version is derived from the
 * manifest hash, so republishing the same build is a verified no-op and a
 * retry after a partial upload only sends what is missing.
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BlobNotFoundError, head, put } from '@vercel/blob'
import dotenv from 'dotenv'

const SNAPSHOT_ARTIFACTS = [
  'embeddings.i8bin',
  'embedding_norms.f32bin',
  'metadata.json',
]
const CHANNELS = new Set(['latest-dev', 'latest-prod'])
const VERSION_PATTERN = /^v[0-9a-f]{16}$/
const IMMUTABLE_MAX_AGE = 365 * 24 * 60 * 60
// Blob's minimum; the default (one month) would pin clients to an old release.
const POINTER_MAX_AGE = 60
const BENCHMARK_ENGINE = 'transformers.js'

function parseArgs(argv) {
  const args = new Map()
  for (let index = 2; index < argv.length; index += 1) {
    const key = argv[index]
    if (!key?.startsWith('--')) continue
    const next = argv[index + 1]
    if (!next || next.startsWith('--')) {
      args.set(key, true)
    } else {
      args.set(key, next)
      index += 1
    }
  }
  return args
}

function loadEnvFiles() {
  const rootDir = resolve(
    fileURLToPath(new URL('.', import.meta.url)),
    '..',
    '..',
    '..',
  )
  dotenv.config({ path: resolve(rootDir, '.env.development'), quiet: true })
  dotenv.config({
    path: resolve(rootDir, '.env.development.local'),
    override: true,
    quiet: true,
  })
}

function sha256Bytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function sha256File(filePath) {
  return sha256Bytes(readFileSync(filePath))
}

export function versionForManifest(manifestSha256) {
  return `v${manifestSha256.slice(0, 16)}`
}

const snapshotPath = (version, fileName) => `datasets/${version}/${fileName}`

function assertChannel(channel) {
  if (!CHANNELS.has(channel))
    throw new Error('--channel must be latest-dev or latest-prod')
}

function readValidatedInputs(inputDir) {
  const manifestPath = resolve(inputDir, 'manifest.json')
  const benchmarkPath = resolve(inputDir, 'benchmark_results.json')
  if (!existsSync(manifestPath))
    throw new Error('Missing manifest.json; run make export and make validate')
  if (!existsSync(benchmarkPath))
    throw new Error('Missing benchmark_results.json; run make benchmark')

  const manifestBytes = readFileSync(manifestPath)
  const manifestSha256 = sha256Bytes(manifestBytes)
  const manifest = JSON.parse(manifestBytes.toString('utf8'))
  const benchmark = JSON.parse(readFileSync(benchmarkPath, 'utf8'))
  if (manifest.schema_version !== 2)
    throw new Error('Only browser contract v2 can be deployed')
  if (benchmark.engine !== BENCHMARK_ENGINE)
    throw new Error(
      `Benchmark must run through the browser pipeline (${BENCHMARK_ENGINE}); run make benchmark`,
    )
  if (!benchmark.passed) throw new Error('Camera benchmark did not pass')
  if (benchmark.dataset_id !== manifest.dataset_id)
    throw new Error('Benchmark belongs to another dataset')
  if (benchmark.manifest_sha256 !== manifestSha256)
    throw new Error('Benchmark belongs to a different manifest revision')

  const declared = new Set(
    Object.values(manifest.artifacts ?? {}).map(
      (descriptor) => descriptor.file,
    ),
  )
  if (
    declared.size !== SNAPSHOT_ARTIFACTS.length ||
    !SNAPSHOT_ARTIFACTS.every((fileName) => declared.has(fileName))
  ) {
    throw new Error('Manifest does not declare the exact v2 artifact set')
  }
  for (const descriptor of Object.values(manifest.artifacts)) {
    const filePath = resolve(inputDir, descriptor.file)
    if (!existsSync(filePath))
      throw new Error(`Missing deployable artifact: ${descriptor.file}`)
    if (statSync(filePath).size !== descriptor.bytes)
      throw new Error(`Byte mismatch: ${descriptor.file}`)
    if (sha256File(filePath) !== descriptor.sha256)
      throw new Error(`Hash mismatch: ${descriptor.file}`)
  }
  return { manifest, manifestSha256 }
}

function contentType(fileName) {
  return fileName.endsWith('.json')
    ? 'application/json'
    : 'application/octet-stream'
}

async function defaultHead(pathname, token) {
  try {
    return await head(pathname, { token })
  } catch (error) {
    if (error instanceof BlobNotFoundError) return null
    throw error
  }
}

async function fetchVerified(url, expected, fetchImpl) {
  const response = await fetchImpl(url, { cache: 'no-store' })
  if (!response.ok)
    throw new Error(`Remote verification failed for ${url}: ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (
    (expected.bytes !== undefined && bytes.length !== expected.bytes) ||
    sha256Bytes(bytes) !== expected.sha256
  ) {
    throw new Error(`Remote artifact mismatch for ${expected.file}`)
  }
  return bytes
}

async function writePointer({ channel, pointer, token, putImpl, dryRun }) {
  const pathname = `channels/${channel}.json`
  console.log(
    `Update channel pointer -> ${pathname} (${pointer.datasetVersion})`,
  )
  if (dryRun) return
  await putImpl(pathname, JSON.stringify(pointer), {
    access: 'public',
    addRandomSuffix: false,
    allowOverwrite: true,
    cacheControlMaxAge: POINTER_MAX_AGE,
    contentType: 'application/json',
    token,
  })
}

export async function publishDataset({
  inputDir,
  channel,
  dryRun = false,
  token,
  putImpl = put,
  headImpl = (pathname) => defaultHead(pathname, token),
  fetchImpl = fetch,
}) {
  assertChannel(channel)
  const { manifest, manifestSha256 } = readValidatedInputs(inputDir)
  if (!dryRun && !token) throw new Error('BLOB_READ_WRITE_TOKEN is not set')
  const version = versionForManifest(manifestSha256)
  console.log(`Publishing dataset ${manifest.dataset_id} as ${version}`)

  const expected = new Map(
    Object.values(manifest.artifacts).map((descriptor) => [
      descriptor.file,
      descriptor,
    ]),
  )
  expected.set('manifest.json', {
    file: 'manifest.json',
    sha256: manifestSha256,
  })
  const urls = new Map()
  // The manifest goes last so a visible manifest implies its artifacts exist.
  for (const fileName of [...SNAPSHOT_ARTIFACTS, 'manifest.json']) {
    const pathname = snapshotPath(version, fileName)
    const filePath = resolve(inputDir, fileName)
    if (dryRun) {
      console.log(`Would upload ${fileName} -> ${pathname}`)
      continue
    }
    const existing = await headImpl(pathname)
    if (existing) {
      console.log(`Exists ${pathname}; verifying instead of uploading`)
      await fetchVerified(existing.url, expected.get(fileName), fetchImpl)
      urls.set(fileName, existing.url)
      continue
    }
    console.log(
      `Upload ${fileName} (${(statSync(filePath).size / 1e6).toFixed(1)} MB) -> ${pathname}`,
    )
    const result = await putImpl(pathname, createReadStream(filePath), {
      access: 'public',
      addRandomSuffix: false,
      allowOverwrite: false,
      cacheControlMaxAge: IMMUTABLE_MAX_AGE,
      contentType: contentType(fileName),
      token,
    })
    urls.set(fileName, result.url)
  }

  if (!dryRun) {
    for (const [fileName, descriptor] of expected) {
      await fetchVerified(urls.get(fileName), descriptor, fetchImpl)
    }
  }

  const pointer = {
    schemaVersion: 1,
    datasetVersion: version,
    datasetId: manifest.dataset_id,
    manifestUrl:
      urls.get('manifest.json') ??
      `dry-run://${snapshotPath(version, 'manifest.json')}`,
    manifestSha256,
  }
  await writePointer({ channel, pointer, token, putImpl, dryRun })
  console.log(
    dryRun
      ? 'Dry run complete; no remote writes performed'
      : `Published ${version} and updated ${channel}`,
  )
  return pointer
}

/** Point a channel at an already published version (promotion or rollback). */
export async function promoteDataset({
  version,
  channel,
  token,
  putImpl = put,
  headImpl = (pathname) => defaultHead(pathname, token),
  fetchImpl = fetch,
}) {
  assertChannel(channel)
  if (!VERSION_PATTERN.test(version ?? ''))
    throw new Error('--promote requires a version like v0123456789abcdef')
  if (!token) throw new Error('BLOB_READ_WRITE_TOKEN is not set')

  const manifestBlob = await headImpl(snapshotPath(version, 'manifest.json'))
  if (!manifestBlob) throw new Error(`Version ${version} is not published`)
  const response = await fetchImpl(manifestBlob.url, { cache: 'no-store' })
  if (!response.ok) throw new Error(`Could not read ${version} manifest`)
  const manifestBytes = Buffer.from(await response.arrayBuffer())
  const manifestSha256 = sha256Bytes(manifestBytes)
  if (versionForManifest(manifestSha256) !== version)
    throw new Error(`Remote manifest for ${version} does not match its version`)
  const manifest = JSON.parse(manifestBytes.toString('utf8'))
  for (const descriptor of Object.values(manifest.artifacts)) {
    const blob = await headImpl(snapshotPath(version, descriptor.file))
    if (!blob)
      throw new Error(`Version ${version} is missing ${descriptor.file}`)
    await fetchVerified(blob.url, descriptor, fetchImpl)
  }

  const pointer = {
    schemaVersion: 1,
    datasetVersion: version,
    datasetId: manifest.dataset_id,
    manifestUrl: manifestBlob.url,
    manifestSha256,
  }
  await writePointer({ channel, pointer, token, putImpl, dryRun: false })
  console.log(`Pointed ${channel} at ${version}`)
  return pointer
}

async function main() {
  loadEnvFiles()
  const args = parseArgs(process.argv)
  const token = process.env.BLOB_READ_WRITE_TOKEN
  const channel = args.get('--channel')
  if (args.has('--promote')) {
    await promoteDataset({ version: args.get('--promote'), channel, token })
    return
  }
  await publishDataset({
    inputDir: resolve(args.get('--input-dir') || 'index_out'),
    channel,
    dryRun: Boolean(args.get('--dry-run')),
    token,
  })
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(
      `Deployment failed: ${error instanceof Error ? error.message : String(error)}`,
    )
    process.exit(1)
  })
}

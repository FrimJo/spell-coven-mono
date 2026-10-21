#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { put } from '@vercel/blob'
import dotenv from 'dotenv'

const DEPLOYABLE_ARTIFACTS = [
  'embeddings.i8bin',
  'embedding_norms.f32bin',
  'metadata.json',
  'manifest.json',
]
const CHANNELS = new Set(['latest-dev', 'latest-prod'])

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
  const scriptDir = fileURLToPath(new URL('.', import.meta.url))
  const rootDir = resolve(scriptDir, '..', '..', '..')
  dotenv.config({ path: resolve(rootDir, '.env.development') })
  dotenv.config({
    path: resolve(rootDir, '.env.development.local'),
    override: true,
  })
}

function sha256File(filePath) {
  const hash = createHash('sha256')
  hash.update(readFileSync(filePath))
  return hash.digest('hex')
}

function readValidatedInputs(inputDir) {
  const manifestPath = resolve(inputDir, 'manifest.json')
  const benchmarkPath = resolve(inputDir, 'benchmark_results.json')
  if (!existsSync(manifestPath))
    throw new Error('Missing manifest.json; run make export and make validate')
  if (!existsSync(benchmarkPath))
    throw new Error('Missing benchmark_results.json; run make benchmark')

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const benchmark = JSON.parse(readFileSync(benchmarkPath, 'utf8'))
  if (manifest.schema_version !== 2)
    throw new Error('Only browser contract v2 can be deployed')
  if (!benchmark.passed) throw new Error('Camera benchmark did not pass')
  if (benchmark.dataset_id !== manifest.dataset_id)
    throw new Error('Benchmark belongs to another dataset')
  if (benchmark.manifest_sha256 !== sha256File(manifestPath)) {
    throw new Error('Benchmark belongs to a different manifest revision')
  }
  const expectedManifestFiles = new Set(DEPLOYABLE_ARTIFACTS.slice(0, -1))
  const declaredManifestFiles = new Set(
    Object.values(manifest.artifacts ?? {}).map(
      (descriptor) => descriptor.file,
    ),
  )
  if (
    expectedManifestFiles.size !== declaredManifestFiles.size ||
    ![...expectedManifestFiles].every((fileName) =>
      declaredManifestFiles.has(fileName),
    )
  ) {
    throw new Error('Manifest does not declare the exact v2 artifact set')
  }

  for (const fileName of DEPLOYABLE_ARTIFACTS) {
    if (!existsSync(resolve(inputDir, fileName)))
      throw new Error(`Missing deployable artifact: ${fileName}`)
  }
  for (const descriptor of Object.values(manifest.artifacts ?? {})) {
    const filePath = resolve(inputDir, descriptor.file)
    if (statSync(filePath).size !== descriptor.bytes)
      throw new Error(`Byte mismatch: ${descriptor.file}`)
    if (sha256File(filePath) !== descriptor.sha256)
      throw new Error(`Hash mismatch: ${descriptor.file}`)
  }
  return { manifest, manifestPath }
}

function computeVersion(manifestPath) {
  const date = new Date().toISOString().slice(0, 10).replaceAll('-', '')
  let gitSha = 'nogit'
  try {
    gitSha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim()
  } catch {
    // The dataset digest still makes the snapshot immutable outside a Git checkout.
  }
  const datasetDigest = sha256File(manifestPath).slice(0, 12)
  return `v${date}-${gitSha}-${datasetDigest}`
}

function contentType(fileName) {
  return fileName.endsWith('.json')
    ? 'application/json'
    : 'application/octet-stream'
}

async function uploadFile({
  token,
  pathname,
  filePath,
  allowOverwrite,
  dryRun,
  putImpl,
}) {
  console.log(
    `Upload ${filePath} (${(statSync(filePath).size / 1e6).toFixed(1)} MB) -> ${pathname}`,
  )
  if (dryRun) return { url: `dry-run://${pathname}` }
  return putImpl(pathname, createReadStream(filePath), {
    access: 'public',
    addRandomSuffix: false,
    allowOverwrite,
    token,
    contentType: contentType(filePath),
  })
}

async function hashResponse(response) {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of response.body) {
    hash.update(chunk)
    bytes += chunk.length
  }
  return { bytes, sha256: hash.digest('hex') }
}

async function verifyRemoteArtifact(url, descriptor, fetchImpl) {
  const response = await fetchImpl(url, { cache: 'no-store' })
  if (!response.ok || !response.body)
    throw new Error(`Remote verification failed for ${url}: ${response.status}`)
  const actual = await hashResponse(response)
  if (
    actual.bytes !== descriptor.bytes ||
    actual.sha256 !== descriptor.sha256
  ) {
    throw new Error(`Remote artifact mismatch for ${descriptor.file}`)
  }
}

export async function publishDataset({
  inputDir,
  channel,
  dryRun = false,
  requestedVersion,
  token,
  putImpl = put,
  fetchImpl = fetch,
}) {
  if (!CHANNELS.has(channel))
    throw new Error('--channel must be latest-dev or latest-prod')

  const { manifest, manifestPath } = readValidatedInputs(inputDir)
  const version = requestedVersion || computeVersion(manifestPath)
  const expectedPrefix = /^v\d{8}-(?:[0-9a-f]+|nogit)-[0-9a-f]{12}$/
  if (!expectedPrefix.test(version))
    throw new Error(
      'Snapshot version must be vYYYYMMDD-<git-sha>-<dataset-digest>',
    )
  const requiredDigest = sha256File(manifestPath).slice(0, 12)
  if (!version.endsWith(`-${requiredDigest}`))
    throw new Error('Snapshot version dataset digest does not match manifest')

  if (!dryRun && !token) throw new Error('BLOB_READ_WRITE_TOKEN is not set')

  console.log(
    `Publishing immutable dataset ${manifest.dataset_id} as ${version}`,
  )
  const uploaded = new Map()
  for (const fileName of DEPLOYABLE_ARTIFACTS) {
    const result = await uploadFile({
      token,
      pathname: `${version}/${fileName}`,
      filePath: resolve(inputDir, fileName),
      allowOverwrite: false,
      dryRun,
      putImpl,
    })
    uploaded.set(fileName, result.url)
  }

  if (!dryRun) {
    for (const descriptor of Object.values(manifest.artifacts)) {
      await verifyRemoteArtifact(
        uploaded.get(descriptor.file),
        descriptor,
        fetchImpl,
      )
    }
    const remoteManifest = await fetchImpl(uploaded.get('manifest.json'), {
      cache: 'no-store',
    })
    if (!remoteManifest.ok)
      throw new Error('Remote manifest verification failed')
    const remoteManifestBytes = Buffer.from(await remoteManifest.arrayBuffer())
    if (
      createHash('sha256').update(remoteManifestBytes).digest('hex') !==
      sha256File(manifestPath)
    ) {
      throw new Error('Remote manifest hash mismatch')
    }
  }

  const pointer = {
    schemaVersion: 1,
    datasetVersion: version,
    manifestUrl: uploaded.get('manifest.json'),
    manifestSha256: sha256File(manifestPath),
  }
  const pointerPath = `channels/${channel}.json`
  console.log(`Update channel pointer -> ${pointerPath}`)
  if (!dryRun) {
    await putImpl(pointerPath, JSON.stringify(pointer), {
      access: 'public',
      addRandomSuffix: false,
      allowOverwrite: true,
      token,
      contentType: 'application/json',
    })
  }
  console.log(
    dryRun
      ? 'Dry run complete; no remote writes performed'
      : `Published ${version} and updated ${channel}`,
  )
  return pointer
}

async function main() {
  loadEnvFiles()
  const args = parseArgs(process.argv)
  await publishDataset({
    inputDir: resolve(args.get('--input-dir') || 'index_out'),
    channel: args.get('--channel'),
    dryRun: Boolean(args.get('--dry-run')),
    requestedVersion: args.get('--version'),
    token: process.env.BLOB_READ_WRITE_TOKEN,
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

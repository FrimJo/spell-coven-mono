import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { promoteDataset, publishDataset } from './deploy_to_blob.mjs'

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function createDataset({ benchmark = {} } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'mtg-image-deploy-'))
  const files = new Map([
    ['embeddings.i8bin', Buffer.from([1, 2, 3])],
    ['embedding_norms.f32bin', Buffer.alloc(4)],
    ['metadata.json', Buffer.from('{}')],
  ])
  const keys = {
    'embeddings.i8bin': 'embeddings',
    'embedding_norms.f32bin': 'embedding_norms',
    'metadata.json': 'metadata',
  }
  const artifacts = {}
  for (const [fileName, bytes] of files) {
    await writeFile(join(directory, fileName), bytes)
    artifacts[keys[fileName]] = {
      file: fileName,
      bytes: bytes.length,
      sha256: sha256(bytes),
    }
  }
  const manifest = { schema_version: 2, dataset_id: 'fixture', artifacts }
  const manifestBytes = Buffer.from(JSON.stringify(manifest))
  files.set('manifest.json', manifestBytes)
  await writeFile(join(directory, 'manifest.json'), manifestBytes)
  await writeFile(
    join(directory, 'benchmark_results.json'),
    JSON.stringify({
      passed: true,
      engine: 'transformers.js',
      dataset_id: manifest.dataset_id,
      manifest_sha256: sha256(manifestBytes),
      ...benchmark,
    }),
  )
  return { directory, files, version: `v${sha256(manifestBytes).slice(0, 16)}` }
}

/** In-memory Blob store with the put/head/fetch surface the deployer uses. */
function fakeStore(initial = new Map()) {
  const objects = new Map(initial)
  const calls = []
  const url = (pathname) => `https://blob.test/${pathname}`
  return {
    objects,
    calls,
    putImpl: async (pathname, body, options) => {
      calls.push({ pathname, options })
      if (objects.has(pathname) && !options.allowOverwrite)
        throw new Error(`blob already exists: ${pathname}`)
      const chunks = []
      if (typeof body === 'string') chunks.push(Buffer.from(body))
      else for await (const chunk of body) chunks.push(Buffer.from(chunk))
      objects.set(pathname, Buffer.concat(chunks))
      return { url: url(pathname) }
    },
    headImpl: async (pathname) =>
      objects.has(pathname) ? { url: url(pathname) } : null,
    fetchImpl: async (target) => {
      const pathname = target.replace('https://blob.test/', '')
      return objects.has(pathname)
        ? new Response(objects.get(pathname), { status: 200 })
        : new Response('missing', { status: 404 })
    },
  }
}

const uploads = (store) =>
  store.calls.filter((call) => !call.pathname.startsWith('channels/'))

test('partial snapshot failure never updates the channel pointer', async () => {
  const { directory } = await createDataset()
  const store = fakeStore()
  const putImpl = async (pathname, body, options) => {
    if (store.calls.length === 1) {
      store.calls.push({ pathname, options })
      throw new Error('simulated upload failure')
    }
    return store.putImpl(pathname, body, options)
  }

  await assert.rejects(
    publishDataset({
      inputDir: directory,
      channel: 'latest-dev',
      token: 't',
      ...store,
      putImpl,
    }),
    /simulated upload failure/,
  )
  assert.equal(
    store.calls.some((call) => call.pathname.startsWith('channels/')),
    false,
  )
})

test('snapshot is content-addressed, immutable, long-cached, and the pointer is short-cached and last', async () => {
  const { directory, version } = await createDataset()
  const store = fakeStore()
  const pointer = await publishDataset({
    inputDir: directory,
    channel: 'latest-prod',
    token: 't',
    ...store,
  })

  assert.equal(pointer.datasetVersion, version)
  assert.ok(
    uploads(store).every(
      (call) =>
        call.pathname.startsWith(`datasets/${version}/`) &&
        call.options.allowOverwrite === false &&
        call.options.cacheControlMaxAge >= 31536000,
    ),
  )
  const last = store.calls.at(-1)
  assert.equal(last.pathname, 'channels/latest-prod.json')
  assert.equal(last.options.allowOverwrite, true)
  assert.equal(last.options.cacheControlMaxAge, 60)
})

test('retrying after a partial upload skips verified files and completes', async () => {
  const { directory } = await createDataset()
  const store = fakeStore()
  let failed = false
  await assert.rejects(
    publishDataset({
      inputDir: directory,
      channel: 'latest-dev',
      token: 't',
      ...store,
      putImpl: async (pathname, body, options) => {
        if (!failed && store.calls.length === 2) {
          failed = true
          throw new Error('network')
        }
        return store.putImpl(pathname, body, options)
      },
    }),
    /network/,
  )
  const before = uploads(store).length

  await publishDataset({
    inputDir: directory,
    channel: 'latest-dev',
    token: 't',
    ...store,
  })
  assert.equal(uploads(store).length - before, 2)
  assert.ok(store.objects.has('channels/latest-dev.json'))
})

test('an existing remote file with different bytes blocks the pointer update', async () => {
  const { directory, version } = await createDataset()
  const store = fakeStore(
    new Map([[`datasets/${version}/metadata.json`, Buffer.from('tampered')]]),
  )
  await assert.rejects(
    publishDataset({
      inputDir: directory,
      channel: 'latest-dev',
      token: 't',
      ...store,
    }),
    /mismatch/,
  )
  assert.equal(store.objects.has('channels/latest-dev.json'), false)
})

test('benchmark results must come from the browser engine', async () => {
  const { directory } = await createDataset({ benchmark: { engine: 'python' } })
  await assert.rejects(
    publishDataset({
      inputDir: directory,
      channel: 'latest-dev',
      dryRun: true,
    }),
    /browser/,
  )
})

test('promote points a channel at an already published version without uploading artifacts', async () => {
  const { directory, version } = await createDataset()
  const store = fakeStore()
  await publishDataset({
    inputDir: directory,
    channel: 'latest-dev',
    token: 't',
    ...store,
  })
  const uploadsBefore = uploads(store).length

  const pointer = await promoteDataset({
    version,
    channel: 'latest-prod',
    token: 't',
    ...store,
  })
  assert.equal(uploads(store).length, uploadsBefore)
  assert.deepEqual(
    JSON.parse(store.objects.get('channels/latest-prod.json')),
    pointer,
  )
  assert.equal(pointer.datasetVersion, version)

  await assert.rejects(
    promoteDataset({
      version: 'v0000000000000000',
      channel: 'latest-prod',
      token: 't',
      ...store,
    }),
    /not published/,
  )
})

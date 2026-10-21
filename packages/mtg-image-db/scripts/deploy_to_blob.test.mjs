import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { publishDataset } from './deploy_to_blob.mjs'

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function createDataset() {
  const directory = await mkdtemp(join(tmpdir(), 'mtg-image-deploy-'))
  const files = new Map([
    ['embeddings.i8bin', Buffer.from([1, 2, 3])],
    ['embedding_norms.f32bin', Buffer.alloc(4)],
    ['metadata.json', Buffer.from('{}')],
  ])
  const artifacts = {}
  for (const [fileName, bytes] of files) {
    await writeFile(join(directory, fileName), bytes)
    const key =
      fileName === 'embeddings.i8bin'
        ? 'embeddings'
        : fileName === 'embedding_norms.f32bin'
          ? 'embedding_norms'
          : 'metadata'
    artifacts[key] = {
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
      dataset_id: manifest.dataset_id,
      manifest_sha256: sha256(manifestBytes),
    }),
  )
  return { directory, files }
}

test('partial snapshot failure never updates the channel pointer', async () => {
  const { directory } = await createDataset()
  const calls = []
  const putImpl = async (pathname, _body, options) => {
    calls.push({ pathname, options })
    if (calls.length === 2) throw new Error('simulated upload failure')
    return { url: `https://blob.test/${pathname}` }
  }

  await assert.rejects(
    publishDataset({
      inputDir: directory,
      channel: 'latest-dev',
      token: 'test-token',
      putImpl,
    }),
    /simulated upload failure/,
  )
  assert.equal(
    calls.some((call) => call.pathname.startsWith('channels/')),
    false,
  )
  assert.equal(calls[0].options.allowOverwrite, false)
})

test('verified snapshot files are immutable and channel pointer updates last', async () => {
  const { directory, files } = await createDataset()
  const calls = []
  const putImpl = async (pathname, _body, options) => {
    calls.push({ pathname, options })
    return { url: `https://blob.test/${pathname}` }
  }
  const fetchImpl = async (url) => {
    const fileName = url.split('/').at(-1)
    return new Response(files.get(fileName), { status: 200 })
  }

  await publishDataset({
    inputDir: directory,
    channel: 'latest-prod',
    token: 'test-token',
    putImpl,
    fetchImpl,
  })
  assert.deepEqual(
    calls.slice(0, 4).map((call) => call.options.allowOverwrite),
    [false, false, false, false],
  )
  assert.equal(calls.at(-1).pathname, 'channels/latest-prod.json')
  assert.equal(calls.at(-1).options.allowOverwrite, true)
})

#!/usr/bin/env node
/**
 * Publication gate: run approved camera crops through the browser pipeline
 * (transformers.js + int8 search) and write benchmark_results.json.
 *
 *   node scripts/benchmark.mjs [--input-dir index_out] [--corpus benchmarks/camera/manifest.json]
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RawImage } from '@huggingface/transformers'

import {
  createEmbedder,
  loadIndex,
  rankIdentities,
  scoreQuery,
} from './browser_pipeline.mjs'

export const GATES = {
  top1: 0.8,
  top5: 0.95,
  minimumSamples: 50,
  minimumIdentities: 25,
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Validate the corpus manifest and fingerprint it together with every image. */
export function readCorpus(corpusPath) {
  if (!existsSync(corpusPath))
    throw new Error(
      `Approved camera corpus manifest is missing: ${corpusPath}. See benchmarks/camera/README.md.`,
    )
  const manifestBytes = readFileSync(corpusPath)
  const corpus = JSON.parse(manifestBytes.toString('utf8'))
  if (corpus.schema_version !== 1)
    throw new Error('Unsupported camera corpus schema version')
  const samples = corpus.samples ?? []
  const baseDir = dirname(corpusPath)
  const fingerprint = createHash('sha256').update(manifestBytes)
  const resolved = samples.map((sample) => {
    if (
      typeof sample?.file !== 'string' ||
      typeof sample?.identity_id !== 'string'
    )
      throw new Error(
        'Every camera sample requires string file and identity_id fields',
      )
    const path = resolve(baseDir, sample.file)
    const inside = relative(baseDir, path)
    if (inside.startsWith('..') || inside.startsWith(sep))
      throw new Error(
        `Benchmark image escapes the corpus directory: ${sample.file}`,
      )
    const bytes = readFileSync(path)
    fingerprint.update(`${sample.file}\0${sha256(bytes)}\0`)
    return { ...sample, path, bytes }
  })
  const identities = new Set(samples.map((sample) => sample.identity_id))
  if (
    samples.length < GATES.minimumSamples ||
    identities.size < GATES.minimumIdentities
  )
    throw new Error(
      `Camera corpus requires at least ${GATES.minimumSamples} samples across ${GATES.minimumIdentities} identities`,
    )
  return {
    samples: resolved,
    identityCount: identities.size,
    sha256: fingerprint.digest('hex'),
  }
}

export async function runBenchmark({ inputDir, corpusPath }) {
  const index = loadIndex(inputDir)
  const corpus = readCorpus(corpusPath)
  const { ids } = index.metadata.identities
  const lookup = new Map(ids.map((id, position) => [id, position]))
  for (const sample of corpus.samples) {
    if (!lookup.has(sample.identity_id))
      throw new Error(
        `Benchmark identity is absent from dataset: ${sample.identity_id}`,
      )
  }

  const embed = await createEmbedder(index.manifest)
  const results = []
  for (const sample of corpus.samples) {
    const image = await RawImage.fromBlob(new Blob([sample.bytes]))
    const scores = scoreQuery(index, await embed(image))
    const top = rankIdentities(scores, index.identityIndexes, ids.length, 5)
    const position = top.findIndex(
      (entry) => entry.identityIndex === lookup.get(sample.identity_id),
    )
    results.push({
      file: sample.file,
      expected: sample.identity_id,
      rank: position === -1 ? null : position + 1,
      top5: top.map((entry) => ({
        identity_id: ids[entry.identityIndex],
        score: entry.score,
      })),
    })
  }

  const top1 =
    results.filter((result) => result.rank === 1).length / results.length
  const top5 =
    results.filter((result) => result.rank !== null).length / results.length
  const passed = top1 >= GATES.top1 && top5 >= GATES.top5
  const report = {
    schema_version: 2,
    engine: 'transformers.js',
    model: {
      id: index.manifest.model.browser_model_id,
      revision: index.manifest.model.browser_model_revision,
      dtype: index.manifest.model.browser_model_dtype,
    },
    dataset_id: index.manifest.dataset_id,
    manifest_sha256: index.manifestSha256,
    corpus: relative(inputDir, corpusPath),
    corpus_sha256: corpus.sha256,
    run_at: new Date().toISOString(),
    sample_count: results.length,
    identity_count: corpus.identityCount,
    top1,
    top5,
    gates: { top1: GATES.top1, top5: GATES.top5 },
    passed,
    misses: results.filter((result) => result.rank !== 1),
  }
  const target = resolve(inputDir, 'benchmark_results.json')
  writeFileSync(`${target}.part`, JSON.stringify(report, null, 2))
  renameSync(`${target}.part`, target)
  return report
}

async function main() {
  const args = process.argv.slice(2)
  const option = (name, fallback) => {
    const position = args.indexOf(name)
    return position === -1 ? fallback : args[position + 1]
  }
  const report = await runBenchmark({
    inputDir: resolve(option('--input-dir', 'index_out')),
    corpusPath: resolve(option('--corpus', 'benchmarks/camera/manifest.json')),
  })
  console.log(
    `Camera benchmark (browser pipeline): top-1 ${(report.top1 * 100).toFixed(1)}%, top-5 ${(report.top5 * 100).toFixed(1)}%`,
  )
  for (const miss of report.misses.slice(0, 20)) {
    console.log(
      `  ${miss.rank === null ? 'miss' : `rank ${miss.rank}`}: ${miss.file} (expected ${miss.expected})`,
    )
  }
  if (!report.passed) {
    console.error('Benchmark gates failed; dataset cannot be published')
    process.exit(1)
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}

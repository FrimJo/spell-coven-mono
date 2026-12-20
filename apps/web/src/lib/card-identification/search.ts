/* eslint-disable @typescript-eslint/no-non-null-assertion -- Hot typed-array loops whose indexes are in bounds by construction; checking each access would slow inference. */
/**
 * Int8 search and identity ranking, ported from
 * packages/mtg-image-db/scripts/browser_pipeline.mjs (scoreQuery, rankIdentities).
 */
import type { Dataset } from './dataset'

export interface CardCandidate {
  /** Oracle identity (one per card, across printings). */
  identityId: string
  /** The best-matching printing of that identity. */
  scryfallId: string
  name: string
  /** Cosine similarity of the crop to that printing. */
  score: number
}

/** Cosine similarity of a unit query against every dequantized row. */
export function scoreQuery(
  dataset: Pick<
    Dataset,
    'count' | 'dimension' | 'embeddings' | 'norms' | 'scale'
  >,
  query: Float32Array,
): Float32Array {
  const { count, dimension, embeddings, norms, scale } = dataset
  const scores = new Float32Array(count)
  for (let row = 0; row < count; row += 1) {
    let dot = 0
    const offset = row * dimension
    for (let column = 0; column < dimension; column += 1) {
      dot += embeddings[offset + column]! * query[column]!
    }
    scores[row] = dot / (scale * norms[row]!)
  }
  return scores
}

/** Best printing per identity, highest score first, at most k identities. */
export function rankCandidates(
  dataset: Dataset,
  query: Float32Array,
  k: number,
): CardCandidate[] {
  const scores = scoreQuery(dataset, query)
  const { identityIndexes, metadata } = dataset
  const identityCount = metadata.identities.ids.length
  const best = new Float32Array(identityCount).fill(-Infinity)
  const bestRow = new Int32Array(identityCount).fill(-1)
  for (let row = 0; row < scores.length; row += 1) {
    const identity = identityIndexes[row]!
    if (scores[row]! > best[identity]!) {
      best[identity] = scores[row]!
      bestRow[identity] = row
    }
  }
  const ranked: number[] = []
  for (let identity = 0; identity < identityCount; identity += 1) {
    if (bestRow[identity] !== -1) ranked.push(identity)
  }
  ranked.sort((left, right) => best[right]! - best[left]!)
  return ranked.slice(0, k).map((identity) => ({
    identityId: metadata.identities.ids[identity]!,
    scryfallId: metadata.records.scryfall_ids[bestRow[identity]!]!,
    name: metadata.identities.card_names[identity]!,
    score: best[identity]!,
  }))
}

// node apply_labels.mjs <scratch>: resolve names on Scryfall, merge into prefill.json + state.json
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const S = process.argv[2]
const ids = JSON.parse(readFileSync(`${S}/label/ids.json`, 'utf8'))
const rotated = new Set([
  4, 25, 39, 47, 50, 51, 53, 55, 56, 58, 59, 60, 62, 65, 67, 68, 69, 86, 87, 88,
  91,
])
const prefill = JSON.parse(readFileSync(`${S}/review/prefill.json`, 'utf8'))
const statePath = `${S}/review/state.json`
const state = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, 'utf8'))
  : {}
const index = new Map()
for (const line of readFileSync(`${S}/bulk/oracle.jsonl`, 'utf8').split('\n')) {
  if (!line.trim()) continue
  const c = JSON.parse(line)
  if (c.layout === 'art_series') continue
  const oracle_id = c.oracle_id ?? c.card_faces?.[0]?.oracle_id
  const names = [c.name, ...(c.card_faces ?? []).map((f) => f.name)]
  // Real cards win over tokens/emblems with the same name.
  const rank = /token|emblem/.test(c.layout) ? 1 : 0
  for (const n of names) {
    const k = n.toLowerCase(),
      prev = index.get(k)
    if (!prev || rank < prev.rank)
      index.set(k, { name: c.name, oracle_id, rank })
  }
}
const cache = new Map(),
  misses = []
let reset = 0
for (const line of readFileSync(`${S}/label/names.txt`, 'utf8')
  .split('\n')
  .filter(Boolean)) {
  const [n, name] = line.split('\t')
  const id = ids[+n]
  if (!cache.has(name)) {
    const e = index.get(name.toLowerCase())
    cache.set(name, e && { name: e.name, oracle_id: e.oracle_id })
  }
  const hit = cache.get(name)
  if (!hit?.oracle_id) {
    misses.push(`${n} ${name}`)
    continue
  }
  prefill[id] = { ...prefill[id], ...hit, by: 'claude' }
  const prev = state[id]
  // Unlabelled crops were rejected only for lack of a reference: back to pending.
  if (!prev || !prev.oracle_id) {
    if (prev?.status === 'rejected') reset++
    state[id] = {
      status: 'pending',
      rotation: rotated.has(+n) ? 270 : 0,
      ...hit,
    }
  }
}
writeFileSync(`${S}/review/prefill.json`, JSON.stringify(prefill, null, 1))
writeFileSync(statePath, JSON.stringify(state, null, 1))
console.log(
  'labelled',
  ids.length - misses.length,
  'reset from rejected',
  reset,
  'misses',
  misses,
)

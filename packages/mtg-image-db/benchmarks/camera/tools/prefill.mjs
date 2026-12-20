// node prefill.mjs <review dir>: OCR text -> Scryfall fuzzy match -> prefill.json
import { readFileSync, writeFileSync } from 'node:fs'

const dir = process.argv[2]
const headers = {
  'User-Agent': 'camera-benchmark-review/0.1',
  Accept: 'application/json',
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const out = {}
for (const line of readFileSync(`${dir}/ocr.tsv`, 'utf8')
  .split('\n')
  .filter(Boolean)) {
  const [file, text = ''] = line.split('\t')
  const id = file.replace(/\.jpg$/, '')
  const guess = text
    .split(' | ')
    .sort((a, b) => b.length - a.length)[0]
    ?.replace(/[^\p{L}\p{N}' ,-]/gu, '')
    .trim()
  out[id] = { ocr: text }
  if (!guess || guess.length < 3) continue
  await sleep(110)
  const res = await fetch(
    `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(guess)}`,
    { headers },
  )
  if (!res.ok) continue
  const card = await res.json()
  out[id].name = card.name
  out[id].oracle_id = card.oracle_id ?? card.card_faces?.[0]?.oracle_id
}
writeFileSync(`${dir}/prefill.json`, JSON.stringify(out, null, 1))
const hits = Object.values(out).filter((v) => v.oracle_id)
console.log(
  `${hits.length}/${Object.keys(out).length} prefilled, ${new Set(hits.map((v) => v.oracle_id)).size} distinct`,
)

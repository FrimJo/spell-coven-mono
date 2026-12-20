// Throwaway review server for the camera benchmark corpus.
// node server.mjs <review dir> <corpus dir> <python> <rf-data dir>
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [reviewDir, corpusDir, python, rfData] = process.argv.slice(2)
const here = dirname(fileURLToPath(import.meta.url))
const statePath = join(reviewDir, 'state.json')
const PORT = 4319

const json = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}
const readBody = (req) =>
  new Promise((resolve) => {
    let data = ''
    req.on('data', (c) => (data += c))
    req.on('end', () => resolve(data ? JSON.parse(data) : null))
  })

// Crops, manifest.json and ATTRIBUTION.md are written by export.py from the source frames.
function exportCorpus() {
  const out = execFileSync(python, [
    '-I',
    join(here, 'export.py'),
    rfData,
    reviewDir,
    corpusDir,
  ])
  return JSON.parse(out.toString().trim().split('\n').pop())
}

// Reachable on the LAN: every request needs the token (URL once, then cookie).
const TOKEN = process.env.REVIEW_TOKEN || randomBytes(9).toString('base64url')
const HOST = process.env.HOST || '127.0.0.1'
// Pages loaded before a restart hold stale state; their saves are refused.
const BOOT = randomBytes(6).toString('hex')
let refIndex
function refUrl(oracleId) {
  if (!refIndex) {
    refIndex = new Map()
    for (const line of readFileSync(
      join(reviewDir, '..', 'bulk', 'oracle.jsonl'),
      'utf8',
    ).split('\n')) {
      if (!line.trim()) continue
      const c = JSON.parse(line)
      const uris = c.image_uris ?? c.card_faces?.[0]?.image_uris
      const id = c.oracle_id ?? c.card_faces?.[0]?.oracle_id
      if (uris?.normal && id) refIndex.set(id, uris.normal)
    }
  }
  return refIndex.get(oracleId)
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  const cookie = /(?:^|;\s*)t=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1]
  if (url.searchParams.get('t') !== TOKEN && cookie !== TOKEN)
    return json(res, 403, { error: 'forbidden' })
  if (url.searchParams.get('t') === TOKEN)
    res.setHeader(
      'Set-Cookie',
      `t=${TOKEN}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400`,
    )
  try {
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end(readFileSync(join(here, 'review.html')))
    }
    if (url.pathname === '/data') {
      return json(res, 200, {
        candidates: JSON.parse(
          readFileSync(join(reviewDir, 'candidates.json'), 'utf8'),
        ),
        prefill: JSON.parse(
          readFileSync(join(reviewDir, 'prefill.json'), 'utf8'),
        ),
        state: existsSync(statePath)
          ? JSON.parse(readFileSync(statePath, 'utf8'))
          : {},
        boot: BOOT,
      })
    }
    if (url.pathname === '/ref') {
      const target = refUrl(url.searchParams.get('id'))
      res.writeHead(target ? 302 : 404, target ? { Location: target } : {})
      return res.end()
    }
    if (url.pathname === '/state' && req.method === 'PUT') {
      if (req.headers['x-boot'] !== BOOT)
        return json(res, 409, { error: 'stale page' })
      writeFileSync(statePath, JSON.stringify(await readBody(req), null, 1))
      return json(res, 200, { ok: true })
    }
    if (url.pathname === '/export' && req.method === 'POST') {
      return json(res, 200, exportCorpus())
    }
    const m = url.pathname.match(/^\/(crops|frames)\/([\w.-]+\.jpg)$/)
    if (m) {
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'max-age=3600',
      })
      return res.end(readFileSync(join(reviewDir, m[1], m[2])))
    }
    json(res, 404, { error: 'not found' })
  } catch (error) {
    json(res, 500, { error: String(error) })
  }
}).listen(PORT, HOST, () => console.log(`http://${HOST}:${PORT}/?t=${TOKEN}`))

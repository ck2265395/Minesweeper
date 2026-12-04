// Builds simplified country outlines for the globe overview.

import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE_URL =
  'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_admin_0_countries.geojson'
const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = path.resolve(CURRENT_DIR, '..', 'public', 'data')
const WORLD_PATH = path.join(DATA_DIR, 'world.json')
const OUTPUT_PATH = path.join(DATA_DIR, 'world-outlines.json')
const TOLERANCE_DEG = 0.16
const PRECISION = 2
const MAX_RING_POINTS = 420
const MIN_RING_SPAN_DEG = 0.6

function perpendicularDistance(point, start, end) {
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  if (dx === 0 && dy === 0) {
    return Math.hypot(point[0] - start[0], point[1] - start[1])
  }
  const t = ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / (dx * dx + dy * dy)
  const clampT = Math.min(1, Math.max(0, t))
  return Math.hypot(point[0] - (start[0] + clampT * dx), point[1] - (start[1] + clampT * dy))
}

function simplify(points, epsilon) {
  if (points.length <= 4) return points
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1
  const stack = [[0, points.length - 1]]
  while (stack.length > 0) {
    const [start, end] = stack.pop()
    let maxDistance = 0
    let maxIndex = -1
    for (let index = start + 1; index < end; index += 1) {
      const distance = perpendicularDistance(points[index], points[start], points[end])
      if (distance > maxDistance) {
        maxDistance = distance
        maxIndex = index
      }
    }
    if (maxDistance > epsilon && maxIndex > 0) {
      keep[maxIndex] = 1
      stack.push([start, maxIndex], [maxIndex, end])
    }
  }
  return points.filter((_, index) => keep[index] === 1)
}

function spanOf(ring) {
  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  for (const [lng, lat] of ring) {
    if (lng < minLng) minLng = lng
    if (lng > maxLng) maxLng = lng
    if (lat < minLat) minLat = lat
    if (lat > maxLat) maxLat = lat
  }
  return Math.max(maxLng - minLng, maxLat - minLat)
}

function decimate(ring) {
  if (ring.length <= MAX_RING_POINTS) return ring
  const step = Math.ceil(ring.length / MAX_RING_POINTS)
  const sampled = ring.filter((_, index) => index % step === 0)
  const first = sampled[0]
  const last = sampled[sampled.length - 1]
  if (first[0] !== last[0] || first[1] !== last[1]) sampled.push(first)
  return sampled
}

function cleanRing(rawRing) {
  const ring = []
  for (const point of rawRing) {
    if (!Array.isArray(point) || point.length < 2) continue
    const lng = Number(point[0])
    const lat = Number(point[1])
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
    const rounded = [Number(lng.toFixed(PRECISION)), Number(lat.toFixed(PRECISION))]
    const previous = ring[ring.length - 1]
    if (previous && previous[0] === rounded[0] && previous[1] === rounded[1]) continue
    ring.push(rounded)
  }
  if (ring.length < 4) return null
  const first = ring[0]
  const last = ring[ring.length - 1]
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]])
  if (spanOf(ring) < MIN_RING_SPAN_DEG) return null
  return ring
}

function extractRings(geometry) {
  if (!geometry) return []
  if (geometry.type === 'Polygon') {
    return geometry.coordinates.slice(0, 1)
  }
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates.map((polygon) => polygon[0]).filter(Boolean)
  }
  return []
}

function pickIso(properties) {
  const candidates = [properties.ISO_A2_EH, properties.ISO_A2, properties.WB_A2]
  for (const candidate of candidates) {
    const code = String(candidate ?? '').trim().toUpperCase()
    if (/^[A-Z]{2}$/.test(code)) return code
  }
  return ''
}

async function main() {
  const [response, worldRaw] = await Promise.all([
    fetch(SOURCE_URL),
    readFile(WORLD_PATH, 'utf8'),
  ])
  if (!response.ok) {
    throw new Error(`download failed: ${response.status}`)
  }
  const geo = await response.json()
  const world = JSON.parse(worldRaw)
  const wanted = new Set(world.countries.map((country) => country.isoA2))

  const outlines = {}
  let ringCount = 0
  let pointCount = 0
  for (const feature of geo.features) {
    const isoA2 = pickIso(feature.properties || {})
    if (!isoA2 || !wanted.has(isoA2)) continue
    const rings = []
    for (const rawRing of extractRings(feature.geometry)) {
      const closed = cleanRing(rawRing)
      if (!closed) continue
      const open = closed.slice(0, -1)
      const simplified = simplify(open, TOLERANCE_DEG)
      const sampled = decimate(simplified)
      if (sampled.length < 4) continue
      sampled.push([sampled[0][0], sampled[0][1]])
      rings.push(sampled)
      ringCount += 1
      pointCount += sampled.length
    }
    if (rings.length > 0) outlines[isoA2] = rings
  }

  const payload = {
    version: 1,
    source: 'Natural Earth 1:110m admin-0 countries (simplified)',
    toleranceDeg: TOLERANCE_DEG,
    outlines,
  }
  await writeFile(OUTPUT_PATH, JSON.stringify(payload), 'utf8')
  const missing = [...wanted].filter((code) => !outlines[code])
  console.log(
    `countries ${Object.keys(outlines).length}/${wanted.size}, rings ${ringCount}, points ${pointCount}`,
  )
  console.log(`missing: ${missing.join(', ') || 'none'}`)
  console.log(`written: ${OUTPUT_PATH}`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

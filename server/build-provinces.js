// Builds simplified province outlines for the China country view.

import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE_URL =
  'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_1_states_provinces.geojson'
const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url))
const OUTPUT_PATH = path.resolve(CURRENT_DIR, '..', 'public', 'data', 'china-provinces.json')
const TOLERANCE_DEG = 0.05
const PRECISION = 3
const MAX_RING_POINTS = 520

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

function decimate(ring) {
  if (ring.length <= MAX_RING_POINTS) return ring
  const step = Math.ceil(ring.length / MAX_RING_POINTS)
  return ring.filter((_, index) => index % step === 0)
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
  return ring
}

function extractRings(geometry) {
  if (!geometry) return []
  if (geometry.type === 'Polygon') return geometry.coordinates.slice(0, 1)
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates.map((polygon) => polygon[0]).filter(Boolean)
  }
  return []
}

async function main() {
  const response = await fetch(SOURCE_URL)
  if (!response.ok) {
    throw new Error(`download failed: ${response.status}`)
  }
  const geo = await response.json()
  const provinces = {}
  let pointCount = 0
  for (const feature of geo.features) {
    const properties = feature.properties || {}
    if (String(properties.iso_a2) !== 'CN') continue
    const isoCode = String(properties.iso_3166_2 || '').toUpperCase()
    if (!/^CN-[A-Z0-9]{2}$/.test(isoCode)) continue
    const rings = []
    for (const rawRing of extractRings(feature.geometry)) {
      const closed = cleanRing(rawRing)
      if (!closed) continue
      const simplified = simplify(closed.slice(0, -1), TOLERANCE_DEG)
      const sampled = decimate(simplified)
      if (sampled.length < 4) continue
      sampled.push([sampled[0][0], sampled[0][1]])
      rings.push(sampled)
      pointCount += sampled.length
    }
    if (rings.length > 0) provinces[isoCode] = rings
  }

  const payload = {
    version: 1,
    source: 'Natural Earth 1:50m admin-1 states and provinces (simplified)',
    toleranceDeg: TOLERANCE_DEG,
    provinces,
  }
  await writeFile(OUTPUT_PATH, JSON.stringify(payload), 'utf8')
  console.log(`provinces ${Object.keys(provinces).length}, points ${pointCount}`)
  console.log(`written: ${OUTPUT_PATH}`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

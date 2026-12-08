// Builds per-country region rasters + outlines from Natural Earth admin-1 data.
// Each region carries its own mercator grid so small islands keep playable detail.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = path.resolve(CURRENT_DIR, '..', 'public', 'data')
const CACHE_DIR = path.join(CURRENT_DIR, '.cache')
const WORLD_PATH = path.join(DATA_DIR, 'world.json')
const ADMIN1_PATH = path.join(CACHE_DIR, 'admin1_10m.geojson')
const ADMIN0_PATH = path.join(CACHE_DIR, 'admin0.geojson')
const OUTPUT_DIR = path.join(DATA_DIR, 'regions')

const MIN_SIDE = 16
const MAX_SIDE = 160
const MAX_CELLS = 12000
// Smallest cell allowed; keeps small countries from becoming millions of cells.
const MIN_CELL_DEG = 0.02
const MIN_LAND_CELLS = 12
const MAX_REFINE_CELLS = 220000
const PRECISION = 3
// Outlines keep finer precision so small territories do not collapse to a line.
const OUTLINE_LNG_PRECISION = 4
const OUTLINE_MERC_PRECISION = 6
const OUTLINE_TOL_CELLS = 0.4
const MAX_RING_POINTS = 520
const DEG = Math.PI / 180

function mercatorDeg(lat) {
  const clamped = Math.min(85, Math.max(-85, lat))
  return Math.log(Math.tan(Math.PI / 4 + (clamped * DEG) / 2)) / DEG
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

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
  const sampled = ring.filter((_, index) => index % step === 0)
  const first = sampled[0]
  const last = sampled[sampled.length - 1]
  if (first[0] !== last[0] || first[1] !== last[1]) sampled.push(first)
  return sampled
}

// Splits a geometry into polygons, each an array of rings (outer + holes).
function geometryPolygons(geometry) {
  if (!geometry || !Array.isArray(geometry.coordinates)) return []
  if (geometry.type === 'Polygon') return [geometry.coordinates]
  if (geometry.type === 'MultiPolygon') return geometry.coordinates
  return []
}

function normalizePolygons(polygons, shiftLng) {
  const result = []
  for (const rings of polygons) {
    const nextRings = []
    for (const ring of rings) {
      const points = []
      for (const point of ring) {
        if (!Array.isArray(point) || point.length < 2) continue
        let lng = Number(point[0])
        const lat = Number(point[1])
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
        if (shiftLng && lng < 0) lng += 360
        points.push([lng, lat])
      }
      if (points.length >= 4) nextRings.push(points)
    }
    if (nextRings.length > 0) result.push(nextRings)
  }
  return result
}

function boundingBox(polygons) {
  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  for (const rings of polygons) {
    for (const ring of rings) {
      for (const [lng, lat] of ring) {
        if (lng < minLng) minLng = lng
        if (lng > maxLng) maxLng = lng
        if (lat < minLat) minLat = lat
        if (lat > maxLat) maxLat = lat
      }
    }
  }
  if (!Number.isFinite(minLng)) return null
  return [minLng, minLat, maxLng, maxLat]
}

function buildGrid(bbox) {
  const [minLng, minLat, maxLng, maxLat] = bbox
  const spanLng = Math.max(1e-4, maxLng - minLng)
  const spanMerc = Math.max(1e-4, mercatorDeg(maxLat) - mercatorDeg(minLat))
  const aspect = spanLng / spanMerc

  let cols = Math.round(Math.sqrt(MAX_CELLS * aspect))
  let rows = Math.round(Math.sqrt(MAX_CELLS / aspect))
  const fit = Math.min(1, MAX_SIDE / cols, MAX_SIDE / rows)
  cols = Math.max(MIN_SIDE, Math.round(cols * fit))
  rows = Math.max(MIN_SIDE, Math.round(rows * fit))

  // Do not over-subdivide small regions; keep cells at least MIN_CELL_DEG wide.
  cols = clamp(cols, MIN_SIDE, Math.max(MIN_SIDE, Math.round(spanLng / MIN_CELL_DEG)))
  rows = clamp(rows, MIN_SIDE, Math.max(MIN_SIDE, Math.round(spanMerc / MIN_CELL_DEG)))

  return {
    rows,
    cols,
    originLng: minLng,
    originLat: maxLat,
    cellLng: spanLng / cols,
    cellSizeMercator: spanMerc / rows,
    bboxDeg: [minLng, minLat, maxLng, maxLat],
  }
}

function refineGrid(grid) {
  return {
    ...grid,
    rows: grid.rows * 2,
    cols: grid.cols * 2,
    cellLng: grid.cellLng / 2,
    cellSizeMercator: grid.cellSizeMercator / 2,
  }
}

function rasterize(polygons, grid) {
  const { rows, cols, originLng, cellLng } = grid
  const topMerc = mercatorDeg(grid.originLat)
  const mask = new Uint8Array(rows * cols)
  for (const rings of polygons) {
    const projected = rings.map((ring) => ring.map(([lng, lat]) => [lng, mercatorDeg(lat)]))
    for (let row = 0; row < rows; row += 1) {
      const scanY = topMerc - (row + 0.5) * grid.cellSizeMercator
      const crossings = []
      for (const ring of projected) {
        for (let index = 0; index < ring.length; index += 1) {
          const [x1, y1] = ring[index]
          const [x2, y2] = ring[(index + 1) % ring.length]
          if (y1 > scanY === y2 > scanY) continue
          crossings.push(x1 + ((scanY - y1) * (x2 - x1)) / (y2 - y1))
        }
      }
      if (crossings.length < 2) continue
      crossings.sort((left, right) => left - right)
      const rowOffset = row * cols
      for (let index = 0; index + 1 < crossings.length; index += 2) {
        const startCol = Math.max(0, Math.ceil((crossings[index] - originLng) / cellLng - 0.5))
        const endCol = Math.min(
          cols - 1,
          Math.floor((crossings[index + 1] - originLng) / cellLng - 0.5),
        )
        if (endCol >= startCol) mask.fill(1, rowOffset + startCol, rowOffset + endCol + 1)
      }
    }
  }
  return mask
}

function countLand(mask) {
  let count = 0
  for (let index = 0; index < mask.length; index += 1) {
    if (mask[index] === 1) count += 1
  }
  return count
}

function buildRaster(polygons, box) {
  let grid = buildGrid(box)
  let mask = rasterize(polygons, grid)
  let landCells = countLand(mask)
  // Tiny islands can vanish at the default resolution; refine until playable.
  while (landCells < MIN_LAND_CELLS * 2 && grid.rows * grid.cols * 4 <= MAX_REFINE_CELLS) {
    grid = refineGrid(grid)
    mask = rasterize(polygons, grid)
    landCells = countLand(mask)
  }
  return { grid, mask, landCells }
}

function maskToRuns(mask, rows, cols) {
  const runs = []
  for (let row = 0; row < rows; row += 1) {
    const offset = row * cols
    let col = 0
    while (col < cols) {
      if (mask[offset + col] !== 1) {
        col += 1
        continue
      }
      const start = col
      while (col < cols && mask[offset + col] === 1) col += 1
      runs.push(row, start, col - start)
    }
  }
  return runs
}

function outlineOf(polygons, grid) {
  const tolerance = Math.max(
    0.002,
    OUTLINE_TOL_CELLS * Math.min(grid.cellLng, grid.cellSizeMercator),
  )
  const rings = []
  for (const polygon of polygons) {
    const outer = polygon[0]
    if (!outer || outer.length < 4) continue
    const projected = outer.map(([lng, lat]) => [lng, mercatorDeg(lat)])
    const open = projected.slice(0, -1)
    const simplified = simplify(open, tolerance)
    const sampled = decimate(simplified)
    if (sampled.length < 3) continue
    const closed = sampled.map(([lng, merc]) => [
      Number(lng.toFixed(OUTLINE_LNG_PRECISION)),
      Number((merc * DEG).toFixed(OUTLINE_MERC_PRECISION)),
    ])
    closed.push([closed[0][0], closed[0][1]])
    rings.push(closed)
  }
  if (rings.length > 0) return rings

  // Degenerate geometry: keep a rectangle so the region is still clickable.
  const bbox = boundingBox(polygons)
  if (!bbox) return []
  const [minLng, minLat, maxLng, maxLat] = bbox
  return [
    [
      [minLng, minLat],
      [maxLng, minLat],
      [maxLng, maxLat],
      [minLng, maxLat],
      [minLng, minLat],
    ].map(([lng, lat]) => [
      Number(lng.toFixed(OUTLINE_LNG_PRECISION)),
      Number((mercatorDeg(lat) * DEG).toFixed(OUTLINE_MERC_PRECISION)),
    ]),
  ]
}

function pickCountries(list) {
  const byIso = new Map()
  for (const country of list) {
    if (!/^[A-Z]{2}$/.test(country.isoA2 || '')) continue
    const current = byIso.get(country.isoA2)
    const size = Array.isArray(country.regions) ? country.regions.length : 0
    const currentSize = current && Array.isArray(current.regions) ? current.regions.length : -1
    if (!current || size > currentSize) byIso.set(country.isoA2, country)
  }
  return byIso
}

function mergeBoxes(boxes) {
  let merged = null
  for (const box of boxes) {
    if (!box) continue
    merged = merged
      ? [
          Math.min(merged[0], box[0]),
          Math.min(merged[1], box[1]),
          Math.max(merged[2], box[2]),
          Math.max(merged[3], box[3]),
        ]
      : box
  }
  return merged
}

async function main() {
  const [worldRaw, admin1Raw, admin0Raw] = await Promise.all([
    readFile(WORLD_PATH, 'utf8'),
    readFile(ADMIN1_PATH, 'utf8'),
    readFile(ADMIN0_PATH, 'utf8'),
  ])
  const world = JSON.parse(worldRaw)
  const admin1 = JSON.parse(admin1Raw)
  const admin0 = JSON.parse(admin0Raw)

  const featuresByCountry = new Map()
  for (const feature of admin1.features) {
    const properties = feature.properties || {}
    const id = String(properties.adm0_a3 || '').trim()
    if (!id) continue
    if (!featuresByCountry.has(id)) featuresByCountry.set(id, new Map())
    featuresByCountry.get(id).set(String(properties.iso_3166_2 || '').toUpperCase(), feature)
  }
  const countryShapes = new Map()
  for (const feature of admin0.features) {
    const id = String(feature.properties?.ADM0_A3 || '').trim()
    if (id) countryShapes.set(id, feature)
  }

  const chosen = pickCountries(world.countries)
  await mkdir(OUTPUT_DIR, { recursive: true })
  const totals = { countries: 0, playableCountries: 0, regions: 0, playableRegions: 0, land: 0 }

  for (const country of world.countries) {
    if (chosen.get(country.isoA2) !== country) {
      country.isPlayable = false
      country.regions = []
      continue
    }
    const features = featuresByCountry.get(country.id) || new Map()
    const worldRegions = Array.isArray(country.regions) ? country.regions : []

    let entries = []
    for (const region of worldRegions) {
      const feature = features.get(String(region.isoCode || '').toUpperCase())
      if (!feature) continue
      entries.push({ region, polygons: geometryPolygons(feature.geometry) })
    }

    // Countries without admin-1 data fall back to a single country-outline region.
    if (entries.length === 0) {
      const shape = countryShapes.get(country.id)
      if (!shape) {
        country.isPlayable = false
        country.regions = []
        continue
      }
      entries = [
        {
          region: {
            isoCode: `${country.isoA2}-ALL`,
            name: country.englishName || country.name || country.isoA2,
            nameZh: country.zhName || country.isoA2,
            center: country.center,
            bbox: country.bbox,
          },
          polygons: geometryPolygons(shape.geometry),
        },
      ]
    }

    const rawBox = mergeBoxes(entries.map((entry) => boundingBox(entry.polygons)))
    const shiftLng = Boolean(rawBox && rawBox[2] - rawBox[0] > 180)
    const regions = {}
    const metaList = []
    for (const entry of entries) {
      const polygons = normalizePolygons(entry.polygons, shiftLng)
      const box = boundingBox(polygons)
      if (!box) continue
      const { grid, mask, landCells } = buildRaster(polygons, box)
      if (landCells === 0) continue
      const playable = landCells >= MIN_LAND_CELLS
      const id = String(entry.region.isoCode)
      regions[id] = {
        landCells,
        grid: {
          rows: grid.rows,
          cols: grid.cols,
          originLng: grid.originLng,
          originLat: grid.originLat,
          cellLng: grid.cellLng,
          cellSizeMercator: grid.cellSizeMercator,
          bboxDeg: grid.bboxDeg,
        },
        runs: maskToRuns(mask, grid.rows, grid.cols),
        outlines: outlineOf(polygons, grid),
      }
      metaList.push({ ...entry.region, id, landCells, playable })
      totals.regions += 1
      totals.land += landCells
      if (playable) totals.playableRegions += 1
    }

    if (metaList.length === 0) {
      country.isPlayable = false
      country.regions = []
      continue
    }

    country.regions = metaList
    country.isPlayable = metaList.some((region) => region.playable)

    const payload = {
      version: 1,
      source: 'Natural Earth 1:10m admin-1 states and provinces',
      isoA2: country.isoA2,
      regions,
    }
    await writeFile(path.join(OUTPUT_DIR, `${country.isoA2}.json`), JSON.stringify(payload), 'utf8')
    totals.countries += 1
    if (country.isPlayable) totals.playableCountries += 1
  }

  world.version = (world.version || 1) + 1
  await writeFile(WORLD_PATH, JSON.stringify(world), 'utf8')
  console.log(JSON.stringify(totals))
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

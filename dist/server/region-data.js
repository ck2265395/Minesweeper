// Loads the authored region files from public/data and turns their horizontal
// run lists into the land mask used by the authoritative game engine.

import { readFile } from 'node:fs/promises'
import path from 'node:path'

const ISO_PATTERN = /^[A-Z]{2}$/
const REGION_ID_PATTERN = /^[A-Za-z0-9-]{1,24}$/
const MINE_RATIO = 0.16
const MIN_MINES = 8
const SAFE_ZONE_CELLS = 9

export function isIsoCode(value) {
  return ISO_PATTERN.test(String(value || ''))
}

export function isRegionId(value) {
  return REGION_ID_PATTERN.test(String(value || ''))
}

export function buildMask(runs, rows, cols) {
  const mask = new Uint8Array(rows * cols)
  if (!Array.isArray(runs)) return mask
  for (let index = 0; index + 2 < runs.length; index += 3) {
    const row = runs[index]
    const start = runs[index + 1]
    const length = runs[index + 2]
    if (!Number.isInteger(row) || !Number.isInteger(start) || !Number.isInteger(length)) continue
    if (row < 0 || row >= rows || start < 0 || start + length > cols) continue
    mask.fill(1, row * cols + start, row * cols + start + length)
  }
  return mask
}

export function defaultMineCount(landCells) {
  const target = Math.round(landCells * MINE_RATIO)
  const capacity = Math.max(1, landCells - SAFE_ZONE_CELLS)
  return Math.max(1, Math.min(Math.max(MIN_MINES, target), capacity))
}

export function defaultSeed(isoA2, regionId) {
  return `${isoA2}-${regionId}`
}

export function createRegionLoader({ regionsDir }) {
  const countryCache = new Map()
  const countryPending = new Map()

  async function loadCountry(isoA2) {
    if (!isIsoCode(isoA2)) return null
    if (countryCache.has(isoA2)) return countryCache.get(isoA2)
    if (countryPending.has(isoA2)) return countryPending.get(isoA2)
    const filePath = path.join(regionsDir, `${isoA2}.json`)
    const pending = readFile(filePath, 'utf8')
      .then((raw) => JSON.parse(raw))
      .then((data) => {
        countryCache.set(isoA2, data)
        countryPending.delete(isoA2)
        return data
      })
      .catch((error) => {
        countryPending.delete(isoA2)
        if (error.code === 'ENOENT') return null
        throw error
      })
    countryPending.set(isoA2, pending)
    return pending
  }

  async function getRegion(isoA2, regionId) {
    if (!isRegionId(regionId)) return null
    const country = await loadCountry(isoA2)
    const region = country && country.regions ? country.regions[regionId] : null
    if (!region || !region.grid) return null
    const rows = Number(region.grid.rows)
    const cols = Number(region.grid.cols)
    if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 2 || cols < 2) return null
    const mask = buildMask(region.runs, rows, cols)
    let landCells = 0
    for (let index = 0; index < mask.length; index += 1) {
      if (mask[index] === 1) landCells += 1
    }
    if (landCells < 2) return null
    return {
      isoA2,
      regionId,
      grid: { ...region.grid, rows, cols },
      mask,
      landCells: Number(region.landCells) || landCells,
      outlines: Array.isArray(region.outlines) ? region.outlines : [],
    }
  }

  return { loadCountry, getRegion }
}

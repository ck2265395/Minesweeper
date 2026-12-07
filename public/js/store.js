// Holds the three-level view state and the per-region minesweeper games.
// Country region files are loaded lazily from data/regions/{ISO}.json.

import {
  GAME_STATUS,
  createGame,
  exportGame,
  getSnapshot,
  importGame,
  reveal,
  chord,
  toggleFlag,
} from './state.js'
import {
  clearProgressEntry,
  loadProgress,
  loadViewState,
  saveProgressEntry,
  saveViewState,
} from './storage.js'

export const VIEW = Object.freeze({
  GLOBE: 'globe',
  COUNTRY: 'country',
  REGION: 'region',
})

const MINE_RATIO = 0.16
const MIN_MINES = 8
const SAFE_ZONE_CELLS = 9
const DEG = Math.PI / 180

// Same density across regions, but never more mines than the safe zone leaves room for.
function mineCountFor(landCells) {
  const target = Math.round(landCells * MINE_RATIO)
  const capacity = Math.max(1, landCells - SAFE_ZONE_CELLS)
  return Math.max(1, Math.min(Math.max(MIN_MINES, target), capacity))
}

function mercatorDeg(lat) {
  const clamped = Math.min(85, Math.max(-85, lat))
  return Math.log(Math.tan(Math.PI / 4 + (clamped * DEG) / 2)) / DEG
}

function randomSeed() {
  return String(Math.floor(Math.random() * 1_000_000_000))
}

function runsToMask(runs, rows, cols) {
  const mask = new Uint8Array(rows * cols)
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

// Keeps one playable entry per ISO code; the data has a few duplicate territories.
function pickCountries(list) {
  const byIso = new Map()
  for (const country of list) {
    if (!/^[A-Z]{2}$/.test(country.isoA2 || '')) continue
    const current = byIso.get(country.isoA2)
    const size = Array.isArray(country.regions) ? country.regions.length : 0
    const currentSize = current && Array.isArray(current.regions) ? current.regions.length : -1
    if (!current || size > currentSize) byIso.set(country.isoA2, country)
  }
  return [...byIso.values()]
}

export function createStore({ world }) {
  const list = pickCountries(Array.isArray(world.countries) ? world.countries : [])
  const countryByIso = new Map(list.map((country) => [country.isoA2, country]))
  const progress = loadProgress()
  const countryFiles = new Map()
  const countryPromises = new Map()
  const games = new Map()
  let view = { name: VIEW.GLOBE, isoA2: null, regionId: null }
  let game = null

  function persistView() {
    if (view.name === VIEW.GLOBE) {
      saveViewState({ view: VIEW.GLOBE })
      return
    }
    saveViewState({ view: view.name, isoA2: view.isoA2, regionId: view.regionId })
  }

  function regionKey(isoA2, regionId) {
    return `${isoA2}:${regionId}`
  }

  function loadCountryFile(isoA2) {
    const loaded = countryFiles.get(isoA2)
    if (loaded) return Promise.resolve(loaded)
    const pending = countryPromises.get(isoA2)
    if (pending) return pending
    const promise = fetch(`./data/regions/${isoA2}.json`, { cache: 'no-cache' })
      .then((response) => {
        if (!response.ok) throw new Error(`${isoA2} -> ${response.status}`)
        return response.json()
      })
      .then((data) => {
        countryFiles.set(isoA2, data)
        countryPromises.delete(isoA2)
        return data
      })
      .catch((error) => {
        countryPromises.delete(isoA2)
        throw error
      })
    countryPromises.set(isoA2, promise)
    return promise
  }

  function regionMeta(isoA2, worldRegion) {
    const regionId = worldRegion.id || worldRegion.isoCode
    const key = regionId ? regionKey(isoA2, regionId) : null
    const entry = key ? progress[key] : null
    const saved = entry && entry.game ? entry.game : null
    const status = saved ? saved.status : GAME_STATUS.READY
    const landCells = Number(worldRegion.landCells) || 0
    const revealed = saved && Array.isArray(saved.revealed) ? saved.revealed.length : 0
    return {
      isoCode: worldRegion.isoCode,
      nameZh: worldRegion.nameZh || worldRegion.zhName || worldRegion.name || regionId,
      center: worldRegion.center,
      regionId,
      landCells,
      playable: Boolean(worldRegion.playable),
      status: entry ? status : 'idle',
      revealedPct: landCells > 0 ? Math.min(100, Math.round((revealed / landCells) * 100)) : 0,
      bestMs: entry ? entry.bestMs : null,
      updatedAt: entry ? entry.updatedAt : null,
    }
  }

  function regionsOf(isoA2) {
    const country = countryByIso.get(isoA2)
    if (!country || !Array.isArray(country.regions)) return []
    return country.regions.map((region) => regionMeta(isoA2, region))
  }

  function canEnterCountry(isoA2) {
    const country = countryByIso.get(isoA2)
    return Boolean(country && country.isPlayable && Array.isArray(country.regions) && country.regions.length > 0)
  }

  function countrySummary(isoA2) {
    const metaList = regionsOf(isoA2)
    const playable = metaList.filter((region) => region.playable)
    return {
      total: metaList.length,
      playable: playable.length,
      playing: playable.filter((region) => region.status === GAME_STATUS.PLAYING).length,
      done: playable.filter((region) => region.status === GAME_STATUS.WON).length,
    }
  }

  function saveEntry(key, nextGame) {
    const previous = progress[key]
    const snapshot = getSnapshot(nextGame)
    let bestMs = previous ? previous.bestMs : null
    if (nextGame.status === GAME_STATUS.WON) {
      bestMs = bestMs === null ? snapshot.elapsedMs : Math.min(bestMs, snapshot.elapsedMs)
    }
    progress[key] = {
      game: exportGame(nextGame),
      bestMs,
      updatedAt: Date.now(),
    }
    saveProgressEntry(key, progress[key])
  }

  function loadGameFor(isoA2, regionId, countryFile) {
    const key = regionKey(isoA2, regionId)
    if (games.has(key)) return games.get(key)
    const region = countryFile.regions[regionId]
    if (!region) return null
    const grid = region.grid
    const mineCount = mineCountFor(region.landCells)
    const entry = progress[key]
    if (entry && entry.game) {
      try {
        if (entry.game.mineCount !== mineCount) throw new Error('stale mine layout')
        const mask = runsToMask(region.runs, grid.rows, grid.cols)
        const restored = importGame(entry.game, Date.now(), { mask })
        games.set(key, restored)
        return restored
      } catch (error) {
        clearProgressEntry(key)
        delete progress[key]
      }
    }
    const mask = runsToMask(region.runs, grid.rows, grid.cols)
    const created = createGame({
      rows: grid.rows,
      cols: grid.cols,
      mineCount,
      seed: `${isoA2}-${regionId}`,
      mask,
    })
    games.set(key, created)
    saveEntry(key, created)
    return created
  }

  function goGlobe() {
    view = { name: VIEW.GLOBE, isoA2: null, regionId: null }
    game = null
    persistView()
  }

  async function goCountry(isoA2) {
    if (!canEnterCountry(isoA2)) return false
    try {
      await loadCountryFile(isoA2)
    } catch (error) {
      return false
    }
    view = { name: VIEW.COUNTRY, isoA2, regionId: null }
    game = null
    persistView()
    return true
  }

  async function goRegion(isoA2, regionId) {
    if (!countryByIso.has(isoA2)) return false
    let countryFile = null
    try {
      countryFile = await loadCountryFile(isoA2)
    } catch (error) {
      return false
    }
    if (!countryFile.regions || !countryFile.regions[regionId]) return false
    view = { name: VIEW.REGION, isoA2, regionId }
    game = loadGameFor(isoA2, regionId, countryFile)
    persistView()
    return Boolean(game)
  }

  function goBack() {
    if (view.name === VIEW.REGION) {
      view = { name: VIEW.COUNTRY, isoA2: view.isoA2, regionId: null }
      game = null
      persistView()
      return
    }
    if (view.name === VIEW.COUNTRY) {
      goGlobe()
    }
  }

  async function restoreLast() {
    const saved = loadViewState()
    if (!saved || typeof saved !== 'object') return
    if (saved.view === VIEW.COUNTRY && canEnterCountry(saved.isoA2)) {
      await goCountry(saved.isoA2)
      return
    }
    if (saved.view === VIEW.REGION && canEnterCountry(saved.isoA2)) {
      const entered = await goRegion(saved.isoA2, saved.regionId)
      if (!entered) await goCountry(saved.isoA2)
    }
  }

  function persistCurrent() {
    if (!game || view.name !== VIEW.REGION) return
    saveEntry(regionKey(view.isoA2, view.regionId), game)
  }

  function currentRegionMeta() {
    if (view.name !== VIEW.REGION) return null
    const metaList = regionsOf(view.isoA2)
    return metaList.find((region) => region.regionId === view.regionId) || null
  }

  function getCountryOutlines() {
    if (!view.isoA2) return {}
    const countryFile = countryFiles.get(view.isoA2)
    if (!countryFile) return {}
    const outlines = {}
    for (const [regionId, region] of Object.entries(countryFile.regions)) {
      if (Array.isArray(region.outlines)) outlines[regionId] = region.outlines
    }
    return outlines
  }

  function outlineCells() {
    if (view.name !== VIEW.REGION) return null
    const countryFile = countryFiles.get(view.isoA2)
    const region = countryFile && countryFile.regions[view.regionId]
    if (!region || !Array.isArray(region.outlines)) return null
    const grid = region.grid
    const topMerc = mercatorDeg(grid.originLat)
    return region.outlines
      .filter((ring) => Array.isArray(ring) && ring.length > 2)
      .map((ring) =>
        ring.map(([lng, mercRadians]) => [
          (lng - grid.originLng) / grid.cellLng,
          (topMerc - mercRadians / DEG) / grid.cellSizeMercator,
        ]),
      )
  }

  function maskBounds() {
    if (!game || !game.mask) return null
    let minRow = Infinity
    let minCol = Infinity
    let maxRow = -Infinity
    let maxCol = -Infinity
    for (let row = 0; row < game.rows; row += 1) {
      for (let col = 0; col < game.cols; col += 1) {
        if (game.mask[row * game.cols + col] !== 1) continue
        if (row < minRow) minRow = row
        if (row > maxRow) maxRow = row
        if (col < minCol) minCol = col
        if (col > maxCol) maxCol = col
      }
    }
    if (!Number.isFinite(minRow)) return null
    return { minRow, minCol, maxRow, maxCol }
  }

  return {
    countries: list,
    hasMap(isoA2) {
      return canEnterCountry(isoA2)
    },
    summary(isoA2) {
      return countrySummary(isoA2)
    },
    regionsOf,
    getView() {
      return { ...view }
    },
    getCountry() {
      return view.isoA2 ? countryByIso.get(view.isoA2) || null : null
    },
    getRegionMeta: currentRegionMeta,
    getCountryOutlines,
    getOutlineCells: outlineCells,
    getMaskBounds: maskBounds,
    getGrid() {
      if (view.name !== VIEW.REGION) return null
      const countryFile = countryFiles.get(view.isoA2)
      const region = countryFile && countryFile.regions[view.regionId]
      return region && region.grid ? { ...region.grid } : null
    },
    getSnapshot() {
      return game ? getSnapshot(game) : null
    },
    goGlobe,
    goCountry,
    goRegion,
    goBack,
    restoreLast,
    reveal(row, col) {
      if (!game) return null
      const result = reveal(game, row, col)
      if (result.ok) persistCurrent()
      return result
    },
    chord(row, col) {
      if (!game) return null
      const result = chord(game, row, col)
      if (result.ok) persistCurrent()
      return result
    },
    flag(row, col) {
      if (!game) return null
      const result = toggleFlag(game, row, col)
      if (result.ok) persistCurrent()
      return result
    },
    resetGame(seed) {
      if (view.name !== VIEW.REGION) return false
      const countryFile = countryFiles.get(view.isoA2)
      const region = countryFile && countryFile.regions[view.regionId]
      if (!region) return false
      const grid = region.grid
      const mineCount = mineCountFor(region.landCells)
      game = createGame({
        rows: grid.rows,
        cols: grid.cols,
        mineCount,
        seed: seed || randomSeed(),
        mask: runsToMask(region.runs, grid.rows, grid.cols),
      })
      games.set(regionKey(view.isoA2, view.regionId), game)
      persistCurrent()
      return true
    },
  }
}

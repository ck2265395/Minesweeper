// Holds the three-level view state and the per-region minesweeper games.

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

// Maps the local raster regions to the Natural Earth province codes.
const LOCAL_REGION_CODES = Object.freeze({
  beijing: 'CN-BJ',
  tianjin: 'CN-TJ',
  hebei: 'CN-HE',
})

const LOCAL_CODE_TO_ID = Object.freeze(
  Object.fromEntries(Object.entries(LOCAL_REGION_CODES).map(([id, code]) => [code, id])),
)

const MINE_RATIO = 0.16
const MIN_MINES = 8

// Keep the density constant across regions. A fixed cap made large regions
// so sparse that a single click flooded across most of the province.
function mineCountFor(landCells) {
  const target = Math.round(landCells * MINE_RATIO)
  return Math.min(Math.max(MIN_MINES, target), Math.max(MIN_MINES, landCells - 9))
}

function mercator(lat) {
  const clamped = Math.min(85, Math.max(-85, lat))
  return Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360))
}

function randomSeed() {
  return String(Math.floor(Math.random() * 1_000_000_000))
}

export function createStore({ world, regions }) {
  const list = Array.isArray(world.countries) ? world.countries : []
  const countryByIso = new Map(list.map((country) => [country.isoA2, country]))
  const localById = new Map((regions.regions || []).map((region) => [region.id, region]))
  const grid = regions.grid
  const cellLng = (grid.bboxDeg[2] - grid.bboxDeg[0]) / grid.cols
  const originMerc = mercator(grid.originLat)
  const progress = loadProgress()
  const cache = new Map()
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

  function regionMeta(isoA2, worldRegion) {
    const regionId = LOCAL_CODE_TO_ID[worldRegion.isoCode] || null
    const key = regionId ? regionKey(isoA2, regionId) : null
    const entry = key ? progress[key] : null
    const saved = entry && entry.game ? entry.game : null
    const status = saved ? saved.status : GAME_STATUS.READY
    const landCells = regionId ? localById.get(regionId).landCells : 0
    const revealed = saved && Array.isArray(saved.revealed) ? saved.revealed.length : 0
    return {
      isoCode: worldRegion.isoCode,
      nameZh: worldRegion.nameZh || worldRegion.zhName || worldRegion.name,
      center: worldRegion.center,
      regionId,
      playable: Boolean(regionId),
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
    return Boolean(country && Array.isArray(country.regions) && country.regions.length > 0)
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

  function loadGameFor(isoA2, regionId) {
    const key = regionKey(isoA2, regionId)
    if (cache.has(key)) return cache.get(key)
    const local = localById.get(regionId)
    if (!local) return null
    const entry = progress[key]
    if (entry && entry.game) {
      try {
        if (entry.game.mineCount !== mineCountFor(local.landCells)) {
          throw new Error('stale mine layout')
        }
        const restored = importGame(entry.game, Date.now(), { mask: local.mask })
        cache.set(key, restored)
        return restored
      } catch (error) {
        clearProgressEntry(key)
        delete progress[key]
      }
    }
    const mineCount = mineCountFor(local.landCells)
    const created = createGame({
      rows: grid.rows,
      cols: grid.cols,
      mineCount,
      seed: `${isoA2}-${regionId}`,
      mask: local.mask,
    })
    cache.set(key, created)
    saveEntry(key, created)
    return created
  }

  function goGlobe() {
    view = { name: VIEW.GLOBE, isoA2: null, regionId: null }
    game = null
    persistView()
  }

  function goCountry(isoA2) {
    if (!canEnterCountry(isoA2)) return false
    view = { name: VIEW.COUNTRY, isoA2, regionId: null }
    game = null
    persistView()
    return true
  }

  function goRegion(isoA2, regionId) {
    const local = localById.get(regionId)
    if (!local || !countryByIso.has(isoA2)) return false
    view = { name: VIEW.REGION, isoA2, regionId }
    game = loadGameFor(isoA2, regionId)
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

  function restoreLast() {
    const saved = loadViewState()
    if (!saved || typeof saved !== 'object') return
    if (saved.view === VIEW.COUNTRY && canEnterCountry(saved.isoA2)) {
      view = { name: VIEW.COUNTRY, isoA2: saved.isoA2, regionId: null }
      return
    }
    if (saved.view === VIEW.REGION && canEnterCountry(saved.isoA2) && localById.has(saved.regionId)) {
      view = { name: VIEW.REGION, isoA2: saved.isoA2, regionId: saved.regionId }
      game = loadGameFor(saved.isoA2, saved.regionId)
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

  function outlineCells() {
    if (view.name !== VIEW.REGION) return null
    const local = localById.get(view.regionId)
    if (!local || !local.outline) return null
    const geometry = local.outline.geometry || local.outline
    const polygons =
      geometry.type === 'Polygon'
        ? [geometry.coordinates]
        : geometry.type === 'MultiPolygon'
          ? geometry.coordinates
          : []
    if (polygons.length === 0) return null
    return polygons
      .map((rings) => rings[0])
      .filter((ring) => ring && ring.length > 2)
      .map((ring) =>
        ring.map(([lng, lat]) => [
          (lng - grid.originLng) / cellLng,
          (originMerc - mercator(lat)) / grid.cellSizeMercator,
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
    getOutlineCells: outlineCells,
    getMaskBounds: maskBounds,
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
      const local = localById.get(view.regionId)
      if (!local) return false
      const mineCount = mineCountFor(local.landCells)
      game = createGame({
        rows: grid.rows,
        cols: grid.cols,
        mineCount,
        seed: seed || randomSeed(),
        mask: local.mask,
      })
      cache.set(regionKey(view.isoA2, view.regionId), game)
      persistCurrent()
      return true
    },
  }
}

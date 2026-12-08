// Holds the three-level view state and talks to the authoritative server.
// The server owns the shared world; the browser only keeps the current camera
// view and lightweight personal settings, and never overwrites world progress
// from older localStorage snapshots.

import { loadViewState, saveViewState } from './storage.js'

export const VIEW = Object.freeze({
  GLOBE: 'globe',
  COUNTRY: 'country',
  REGION: 'region',
})

const SNAPSHOT_VERSION = 1
const DEG = Math.PI / 180

function mercatorDeg(lat) {
  const clamped = Math.min(85, Math.max(-85, lat))
  return Math.log(Math.tan(Math.PI / 4 + (clamped * DEG) / 2)) / DEG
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

function createActionId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function elapsedOf(payload, at = Date.now()) {
  if (payload.status === 'ready' || !Number.isFinite(payload.startedAt)) return 0
  const end = Number.isFinite(payload.endedAt) ? payload.endedAt : at
  return Math.max(0, end - payload.startedAt)
}

async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...options,
  })
  let payload = null
  try {
    payload = await response.json()
  } catch (error) {
    payload = null
  }
  if (!response.ok) {
    const reason = (payload && payload.desc) || `http-${response.status}`
    const failure = new Error(reason)
    failure.status = response.status
    failure.reason = reason
    throw failure
  }
  return payload ? payload.data : null
}

function buildSnapshot(payload, region) {
  const size = payload.rows * payload.cols
  const revealed = new Uint8Array(size)
  for (const index of payload.revealed || []) {
    if (Number.isInteger(index) && index >= 0 && index < size) revealed[index] = 1
  }
  const flagged = new Uint8Array(size)
  for (const index of payload.flagged || []) {
    if (Number.isInteger(index) && index >= 0 && index < size) flagged[index] = 1
  }
  const adjacent = new Uint8Array(size)
  for (const [key, value] of Object.entries(payload.adjacent || {})) {
    const index = Number(key)
    if (Number.isInteger(index) && index >= 0 && index < size) adjacent[index] = Number(value) || 0
  }
  let mines = null
  if (Array.isArray(payload.mines)) {
    mines = new Uint8Array(size)
    for (const index of payload.mines) {
      if (Number.isInteger(index) && index >= 0 && index < size) mines[index] = 1
    }
  }
  return {
    ...payload,
    version: SNAPSHOT_VERSION,
    mask: region ? region.mask : null,
    revealed,
    flagged,
    adjacent,
    mines,
    elapsedMs: elapsedOf(payload),
  }
}

export function createStore({ world, clientId = '' }) {
  const list = pickCountries(Array.isArray(world.countries) ? world.countries : [])
  const countryByIso = new Map(list.map((country) => [country.isoA2, country]))
  const countryFiles = new Map()
  const countryPromises = new Map()
  let view = { name: VIEW.GLOBE, isoA2: null, regionId: null }
  let worldRegions = {}
  let current = null
  let currentRegion = null
  let player = null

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

  function hasSnapshotFor(isoA2, regionId) {
    return (
      current &&
      view.name === VIEW.REGION &&
      view.isoA2 === isoA2 &&
      view.regionId === regionId
    )
  }

  function regionMeta(isoA2, worldRegion) {
    const regionId = worldRegion.id || worldRegion.isoCode
    const key = regionId ? regionKey(isoA2, regionId) : null
    const record = key ? worldRegions[key] : null
    const landCells = Number(worldRegion.landCells) || 0
    let status = record ? record.status : 'idle'
    let revealedCount = record ? Number(record.revealedCount) || 0 : 0
    let bestMs = record && Number.isFinite(record.bestMs) ? record.bestMs : null
    let operator = record ? record.operator || null : null
    if (key && hasSnapshotFor(isoA2, regionId)) {
      status = current.status
      revealedCount = current.revealedCount
      operator = current.operator || null
    }
    return {
      isoCode: worldRegion.isoCode,
      nameZh: worldRegion.nameZh || worldRegion.zhName || worldRegion.name || regionId,
      center: worldRegion.center,
      regionId,
      landCells,
      playable: Boolean(worldRegion.playable),
      status,
      revealedPct: landCells > 0 ? Math.min(100, Math.round((revealedCount / landCells) * 100)) : 0,
      bestMs,
      operator,
      conqueror: record ? record.conqueror || null : null,
      operatorMine: Boolean(operator && player && operator.openId === player.openId),
      updatedAt: record ? record.updatedAt : null,
    }
  }

  function regionsOf(isoA2) {
    const country = countryByIso.get(isoA2)
    if (!country || !Array.isArray(country.regions)) return []
    return country.regions.map((region) => regionMeta(isoA2, region))
  }

  function canEnterCountry(isoA2) {
    const country = countryByIso.get(isoA2)
    return Boolean(
      country && country.isPlayable && Array.isArray(country.regions) && country.regions.length > 0,
    )
  }

  function countrySummary(isoA2) {
    const metaList = regionsOf(isoA2)
    const playable = metaList.filter((region) => region.playable)
    return {
      total: metaList.length,
      playable: playable.length,
      playing: playable.filter((region) => region.status === 'playing').length,
      done: playable.filter((region) => region.status === 'won').length,
    }
  }

  function applySnapshot(isoA2, regionId, payload) {
    if (!payload) return null
    const countryFile = countryFiles.get(isoA2)
    const region = countryFile && countryFile.regions ? countryFile.regions[regionId] : null
    current = buildSnapshot(payload, region)
    currentRegion = { isoA2, regionId }
    updateWorldEntry(isoA2, regionId, payload)
    if (payload.player) player = payload.player
    return current
  }

  function updateWorldEntry(isoA2, regionId, payload) {
    const key = regionKey(isoA2, regionId)
    const existing = worldRegions[key] || {}
    const landCells = Number(payload.landCells) || 0
    const revealedCount = Number(payload.revealedCount) || 0
    worldRegions[key] = {
      status: payload.status,
      seed: payload.seed,
      landCells,
      revealedCount,
      revealedPct: landCells > 0 ? Math.min(100, Math.round((revealedCount / landCells) * 100)) : 0,
      bestMs: existing.bestMs === undefined ? null : existing.bestMs,
      operator: payload.operator || null,
      conqueror: payload.conqueror || existing.conqueror || null,
      center: payload.center || existing.center || null,
      updatedAt: payload.updatedAt,
    }
  }

  async function postJson(path, payload) {
    return requestJson(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }

  function postLeave(isoA2, regionId) {
    if (!clientId) return
    const payload = { clientId }
    if (isoA2 && regionId) {
      payload.isoA2 = isoA2
      payload.regionId = regionId
    }
    postJson('/api/presence/leave', payload).catch(() => {})
  }

  function releaseCurrentRegion() {
    if (view.name !== VIEW.REGION) return
    postLeave(view.isoA2, view.regionId)
  }

  function roleOf() {
    if (view.name !== VIEW.REGION || !current) return null
    if (!current.operator) return 'operator'
    const myId = player ? player.openId : null
    return current.operator.openId === myId ? 'operator' : 'spectator'
  }

  function operatorOf() {
    if (!current || !current.operator) return null
    return { ...current.operator }
  }

  async function refreshWorld() {
    const data = await requestJson('/api/world')
    if (!data) return null
    worldRegions = data.regions || {}
    player = data.player || null
    return data
  }

  async function refreshCurrentGame() {
    if (view.name !== VIEW.REGION) return null
    const data = await requestJson(
      `/api/game/${encodeURIComponent(view.isoA2)}/${encodeURIComponent(view.regionId)}`,
    )
    if (!data || !data.snapshot) return null
    applySnapshot(view.isoA2, view.regionId, data.snapshot)
    if (data.player) player = data.player
    return current
  }

  function goGlobe() {
    releaseCurrentRegion()
    view = { name: VIEW.GLOBE, isoA2: null, regionId: null }
    current = null
    currentRegion = null
    persistView()
  }

  async function goCountry(isoA2) {
    if (!canEnterCountry(isoA2)) return false
    try {
      await loadCountryFile(isoA2)
    } catch (error) {
      return false
    }
    releaseCurrentRegion()
    view = { name: VIEW.COUNTRY, isoA2, regionId: null }
    current = null
    currentRegion = null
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
    try {
      if (clientId) {
        try {
          const data = await postJson('/api/regions/enter', { isoA2, regionId, clientId })
          if (!data || !data.snapshot) throw new Error('enter-failed')
          applySnapshot(isoA2, regionId, data.snapshot)
          if (data.player) player = data.player
        } catch (error) {
          // Anonymous visitors can still watch a region through the public read.
          if (error.status !== 401) throw error
          await refreshCurrentGame()
        }
      } else {
        await refreshCurrentGame()
      }
    } catch (error) {
      view = { name: VIEW.COUNTRY, isoA2, regionId: null }
      current = null
      currentRegion = null
      return false
    }
    persistView()
    return Boolean(current)
  }

  function goBack() {
    if (view.name === VIEW.REGION) {
      releaseCurrentRegion()
      view = { name: VIEW.COUNTRY, isoA2: view.isoA2, regionId: null }
      current = null
      currentRegion = null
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
    const mask = current ? current.mask : null
    if (!current || !mask) return null
    let minRow = Infinity
    let minCol = Infinity
    let maxRow = -Infinity
    let maxCol = -Infinity
    for (let row = 0; row < current.rows; row += 1) {
      for (let col = 0; col < current.cols; col += 1) {
        if (mask[row * current.cols + col] !== 1) continue
        if (row < minRow) minRow = row
        if (row > maxRow) maxRow = row
        if (col < minCol) minCol = col
        if (col > maxCol) maxCol = col
      }
    }
    if (!Number.isFinite(minRow)) return null
    return { minRow, minCol, maxRow, maxCol }
  }

  function getSnapshot() {
    if (!current) return null
    return { ...current, elapsedMs: elapsedOf(current) }
  }

  async function sendAction(action, row, col) {
    if (view.name !== VIEW.REGION || !currentRegion) {
      return { ok: false, reason: 'no-region' }
    }
    const payload = {
      isoA2: currentRegion.isoA2,
      regionId: currentRegion.regionId,
      action,
      row,
      col,
      actionId: createActionId(),
    }
    try {
      const data = await requestJson('/api/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      applySnapshot(currentRegion.isoA2, currentRegion.regionId, data && data.snapshot)
      if (data && data.player) player = data.player
      refreshWorld().catch(() => {})
      return { ok: true, ...(data ? data.result : {}) }
    } catch (error) {
      if (error.status === 401) {
        return { ok: false, authRequired: true, reason: error.reason }
      }
      if (error.status === 409) {
        // The shared world may have moved on; pull the authoritative snapshot.
        refreshCurrentGame().catch(() => {})
      }
      return { ok: false, reason: error.reason || error.message, status: error.status }
    }
  }

  async function resetGame(seed) {
    if (view.name !== VIEW.REGION || !currentRegion) {
      return { ok: false, reason: 'no-region' }
    }
    const payload = {
      isoA2: currentRegion.isoA2,
      regionId: currentRegion.regionId,
    }
    if (seed) payload.seed = String(seed)
    try {
      const data = await requestJson('/api/admin/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      applySnapshot(currentRegion.isoA2, currentRegion.regionId, data && data.snapshot)
      refreshWorld().catch(() => {})
      return { ok: true, seed: data && data.snapshot ? data.snapshot.seed : '' }
    } catch (error) {
      if (error.status === 401) {
        return { ok: false, authRequired: true, reason: error.reason }
      }
      return { ok: false, reason: error.reason || error.message, status: error.status }
    }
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
    getSnapshot,
    getPlayer() {
      return player
    },
    getRole() {
      return roleOf()
    },
    getOperator() {
      return operatorOf()
    },
    refreshWorld,
    refreshCurrentGame,
    refreshPresence() {
      return requestJson('/api/presence')
    },
    async heartbeat() {
      if (!clientId) return null
      const payload = { clientId }
      if (view.name === VIEW.REGION) {
        payload.isoA2 = view.isoA2
        payload.regionId = view.regionId
      }
      try {
        return await postJson('/api/presence/heartbeat', payload)
      } catch (error) {
        return null
      }
    },
    leavePresence() {
      postLeave()
    },
    async fetchProfile(openId) {
      const data = await requestJson(`/api/players/${encodeURIComponent(openId)}`)
      return data ? data.profile : null
    },
    async updatePrivacy(publicProfile) {
      const data = await postJson('/api/settings/privacy', { publicProfile })
      if (data && data.player) player = data.player
      return data ? data.player : null
    },
    async updateProfile(patch) {
      const data = await postJson('/api/settings/profile', patch)
      if (data && data.player) player = data.player
      return data ? data.player : null
    },
    goGlobe,
    goCountry,
    goRegion,
    goBack,
    restoreLast,
    reveal(row, col) {
      return sendAction('reveal', row, col)
    },
    chord(row, col) {
      return sendAction('chord', row, col)
    },
    flag(row, col) {
      return sendAction('flag', row, col)
    },
    resetGame,
    getWorldRegions() {
      return worldRegions
    },
    fetchLeaderboard() {
      return requestJson('/api/leaderboard')
    },
    async saveMemory(payload) {
      const data = await postJson('/api/memory', payload)
      if (current && data && data.memory) current.memory = data.memory
      if (view.name === VIEW.REGION) refreshCurrentGame().catch(() => {})
      return data ? data.memory : null
    },
  }
}

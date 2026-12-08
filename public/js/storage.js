// Domain-level persistence on top of the versioned envelope in persistence.js.
// Progress is validated entry by entry, so one corrupt region save cannot take
// down the rest of the list or the page.

import { readData, writeData, removeData } from './persistence.js'

const LEGACY_PROGRESS_KEY = 'minesweeper-world:progress:v1'
const LEGACY_VIEW_KEY = 'minesweeper-world:view:v1'
const LEGACY_WHEEL_KEY = 'minesweeper-world:wheel-mode:v1'
const VIEW_NAMES = new Set(['globe', 'country', 'region'])
const SNAPSHOT_VERSION = 1

let progressCache = null

function isGameSnapshot(game) {
  return Boolean(
    game &&
      typeof game === 'object' &&
      game.version === SNAPSHOT_VERSION &&
      Number.isInteger(game.rows) &&
      game.rows > 0 &&
      Number.isInteger(game.cols) &&
      game.cols > 0 &&
      Number.isInteger(game.mineCount) &&
      game.mineCount >= 0 &&
      typeof game.seed === 'string' &&
      typeof game.status === 'string' &&
      Array.isArray(game.revealed) &&
      Array.isArray(game.flagged),
  )
}

function sanitizeEntry(entry) {
  if (!entry || typeof entry !== 'object' || !isGameSnapshot(entry.game)) return null
  const best = Number(entry.bestMs)
  return {
    game: entry.game,
    bestMs: Number.isFinite(best) && best > 0 ? best : null,
    updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : Date.now(),
  }
}

function sanitizeProgress(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const clean = {}
  for (const [key, entry] of Object.entries(value)) {
    if (!/^[A-Z]{2}:/.test(key)) continue
    const safe = sanitizeEntry(entry)
    if (safe) clean[key] = safe
  }
  return clean
}

function sanitizeView(value) {
  if (!value || typeof value !== 'object' || !VIEW_NAMES.has(value.view)) return null
  if (value.view === 'globe') return { view: 'globe' }
  const isoA2 = typeof value.isoA2 === 'string' && /^[A-Z]{2}$/.test(value.isoA2) ? value.isoA2 : null
  if (!isoA2) return null
  if (value.view === 'country') return { view: 'country', isoA2 }
  if (typeof value.regionId !== 'string' || !value.regionId) return null
  return { view: 'region', isoA2, regionId: value.regionId }
}

export function loadProgress() {
  if (progressCache) return progressCache
  const stored = readData('progress', {
    legacyKey: LEGACY_PROGRESS_KEY,
    migrate(raw) {
      try {
        const parsed = JSON.parse(raw)
        const clean = sanitizeProgress(parsed)
        return Object.keys(clean).length > 0 ? clean : null
      } catch (error) {
        return null
      }
    },
  })
  progressCache = sanitizeProgress(stored)
  return progressCache
}

export function saveProgressEntry(key, entry) {
  if (!key) return false
  const safe = sanitizeEntry(entry)
  if (!safe) return false
  const progress = loadProgress()
  progress[key] = safe
  return writeData('progress', progress)
}

// Clears one region only. Other regions, best times, and the view stay intact.
export function clearProgressEntry(key) {
  if (!key) return
  const progress = loadProgress()
  delete progress[key]
  writeData('progress', progress, { immediate: true })
}

export function loadViewState() {
  const stored = readData('view', {
    legacyKey: LEGACY_VIEW_KEY,
    migrate(raw) {
      try {
        return sanitizeView(JSON.parse(raw))
      } catch (error) {
        return null
      }
    },
  })
  const view = sanitizeView(stored)
  if (stored && !view) removeData('view')
  return view
}

export function saveViewState(state) {
  const view = sanitizeView(state)
  if (!view) return
  writeData('view', view, { immediate: true })
}

export function loadWheelMode() {
  const stored = readData('wheel-mode', {
    legacyKey: LEGACY_WHEEL_KEY,
    migrate(raw) {
      return raw === 'pan' || raw === 'zoom' ? raw : null
    },
  })
  return stored === 'pan' ? 'pan' : 'zoom'
}

export function saveWheelMode(mode) {
  writeData('wheel-mode', mode === 'pan' ? 'pan' : 'zoom', { immediate: true })
}

export function loadSoundEnabled() {
  const stored = readData('sound-enabled')
  return stored !== false
}

export function saveSoundEnabled(enabled) {
  writeData('sound-enabled', Boolean(enabled), { immediate: true })
}

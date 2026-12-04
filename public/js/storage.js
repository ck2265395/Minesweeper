// Browser persistence. All storage failures degrade to in-memory play.

import { exportGame, importGame } from './state.js'

const SAVE_KEY = 'minesweeper-world:save:v1'
const BEST_KEY = 'minesweeper-world:best:v1'
const WHEEL_MODE_KEY = 'minesweeper-world:wheel-mode:v1'
const PROGRESS_KEY = 'minesweeper-world:progress:v1'
const VIEW_KEY = 'minesweeper-world:view:v1'

function getStorage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch (error) {
    return null
  }
}

export function saveGame(game) {
  const storage = getStorage()
  if (!storage) return false
  try {
    storage.setItem(SAVE_KEY, JSON.stringify(exportGame(game)))
    return true
  } catch (error) {
    return false
  }
}

export function loadGame() {
  const storage = getStorage()
  if (!storage) return null
  try {
    const raw = storage.getItem(SAVE_KEY)
    if (!raw) return null
    return importGame(JSON.parse(raw))
  } catch (error) {
    storage.removeItem(SAVE_KEY)
    return null
  }
}

export function clearGame() {
  const storage = getStorage()
  if (!storage) return
  try {
    storage.removeItem(SAVE_KEY)
  } catch (error) {
    // Ignore storage cleanup failures.
  }
}

export function loadBestTime() {
  const storage = getStorage()
  if (!storage) return null
  try {
    const value = Number(storage.getItem(BEST_KEY))
    return Number.isFinite(value) && value > 0 ? value : null
  } catch (error) {
    return null
  }
}

export function loadWheelMode() {
  const storage = getStorage()
  if (!storage) return 'zoom'
  try {
    return storage.getItem(WHEEL_MODE_KEY) === 'pan' ? 'pan' : 'zoom'
  } catch (error) {
    return 'zoom'
  }
}

export function saveWheelMode(mode) {
  const storage = getStorage()
  if (!storage) return
  try {
    storage.setItem(WHEEL_MODE_KEY, mode === 'pan' ? 'pan' : 'zoom')
  } catch (error) {
    // Ignore storage write failures.
  }
}

export function saveBestTime(elapsedMs) {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return loadBestTime()
  const storage = getStorage()
  const current = loadBestTime()
  const best = current === null ? elapsedMs : Math.min(current, elapsedMs)
  if (storage) {
    try {
      storage.setItem(BEST_KEY, String(best))
    } catch (error) {
      // Ignore storage write failures.
    }
  }
  return best
}

export function loadProgress() {
  const storage = getStorage()
  if (!storage) return {}
  try {
    const raw = storage.getItem(PROGRESS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch (error) {
    return {}
  }
}

export function saveProgressEntry(key, entry) {
  const storage = getStorage()
  if (!storage || !key) return false
  try {
    const progress = loadProgress()
    progress[key] = entry
    storage.setItem(PROGRESS_KEY, JSON.stringify(progress))
    return true
  } catch (error) {
    return false
  }
}

export function clearProgressEntry(key) {
  const storage = getStorage()
  if (!storage || !key) return
  try {
    const progress = loadProgress()
    delete progress[key]
    storage.setItem(PROGRESS_KEY, JSON.stringify(progress))
  } catch (error) {
    // Ignore storage write failures.
  }
}

export function loadViewState() {
  const storage = getStorage()
  if (!storage) return null
  try {
    const raw = storage.getItem(VIEW_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch (error) {
    return null
  }
}

export function saveViewState(state) {
  const storage = getStorage()
  if (!storage) return
  try {
    storage.setItem(VIEW_KEY, JSON.stringify(state))
  } catch (error) {
    // Ignore storage write failures.
  }
}

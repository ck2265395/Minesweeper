// Entry point: wires state, rules, camera, renderer, input, and storage together.

import { DEFAULT_BOARD } from './rules.js'
import {
  GAME_STATUS,
  chord,
  createGame,
  getSnapshot,
  reveal,
  toggleFlag,
} from './state.js'
import { createCamera } from './camera.js'
import { createRenderer } from './renderer.js'
import { attachInput } from './input.js'
import {
  clearGame,
  loadBestTime,
  loadGame,
  loadWheelMode,
  saveBestTime,
  saveGame,
  saveWheelMode,
} from './storage.js'

const DOUBLE_TAP_MS = 320

const STATUS_TEXT = Object.freeze({
  [GAME_STATUS.READY]: '准备开始',
  [GAME_STATUS.PLAYING]: '进行中',
  [GAME_STATUS.WON]: '完成',
  [GAME_STATUS.LOST]: '触雷',
})

const canvas = document.querySelector('#board')
const mineCountElement = document.querySelector('#mine-count')
const timerElement = document.querySelector('#timer')
const progressElement = document.querySelector('#progress')
const bestElement = document.querySelector('#best-time')
const statusPill = document.querySelector('#status-pill')
const statusText = document.querySelector('#status-text')
const seedInput = document.querySelector('#seed-input')
const newGameButton = document.querySelector('#new-game')
const applySeedButton = document.querySelector('#apply-seed')
const zoomOutButton = document.querySelector('#zoom-out')
const zoomInButton = document.querySelector('#zoom-in')
const zoomResetButton = document.querySelector('#zoom-reset')
const flagModeButton = document.querySelector('#flag-mode')
const wheelModeSelect = document.querySelector('#wheel-mode')

const camera = createCamera()
const renderer = createRenderer(canvas, camera)

let game = loadGame()
let hoverCell = null
let bestTime = loadBestTime()
let flagMode = false
let wheelMode = loadWheelMode()
let lastTap = null

function createSeed() {
  return String(Math.floor(Math.random() * 1_000_000_000))
}

function formatDuration(elapsedMs) {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function updateHud(snapshot) {
  const safeCellCount = snapshot.rows * snapshot.cols - snapshot.mineCount
  const revealedMine = snapshot.explodedIndex >= 0 ? 1 : 0
  const revealedSafe = Math.min(snapshot.revealedCount - revealedMine, safeCellCount)

  mineCountElement.textContent = String(Math.max(0, snapshot.minesRemaining))
  timerElement.textContent = formatDuration(snapshot.elapsedMs)
  progressElement.textContent = `${revealedSafe} / ${safeCellCount}`
  bestElement.textContent = bestTime === null ? '—' : formatDuration(bestTime)
  statusPill.dataset.state = snapshot.status
  statusText.textContent = STATUS_TEXT[snapshot.status]
}

function updateZoomLabel() {
  zoomResetButton.textContent = `${Math.round(camera.getZoomPercent())}%`
}

function refresh() {
  const snapshot = getSnapshot(game)
  renderer.render(snapshot, { hover: hoverCell, flagMode })
  updateHud(snapshot)
  updateZoomLabel()
}

function resetTransientState() {
  hoverCell = null
  lastTap = null
}

function handleReveal(cell) {
  const result = reveal(game, cell.row, cell.col)
  if (!result.ok) return
  if (result.status === GAME_STATUS.WON) {
    bestTime = saveBestTime(getSnapshot(game).elapsedMs)
  }
  saveGame(game)
  refresh()
}

function handleChord(cell) {
  const result = chord(game, cell.row, cell.col)
  if (!result.ok) return
  if (result.status === GAME_STATUS.WON) {
    bestTime = saveBestTime(getSnapshot(game).elapsedMs)
  }
  saveGame(game)
  refresh()
}

function handleFlag(cell) {
  const result = toggleFlag(game, cell.row, cell.col)
  lastTap = null
  if (!result.ok) return
  saveGame(game)
  refresh()
}

function handleTap(cell) {
  const index = cell.row * game.cols + cell.col
  const now = performance.now()

  if (
    !flagMode &&
    lastTap &&
    lastTap.index === index &&
    now - lastTap.time <= DOUBLE_TAP_MS &&
    lastTap.wasRevealed
  ) {
    lastTap = null
    handleChord(cell)
    return
  }

  if (flagMode) {
    lastTap = null
    handleFlag(cell)
    return
  }

  lastTap = {
    index,
    time: now,
    wasRevealed: game.revealed[index] === 1,
  }
  handleReveal(cell)
}

function changeZoom(factor) {
  if (!camera.zoomBy(factor)) return
  resetTransientState()
  refresh()
}

function resetView() {
  camera.resetView()
  resetTransientState()
  refresh()
}

function setFlagMode(enabled) {
  flagMode = enabled
  flagModeButton.setAttribute('aria-pressed', String(flagMode))
  canvas.classList.toggle('is-flag-mode', flagMode)
  lastTap = null
  refresh()
}

function startNewGame(seed) {
  game = createGame({ ...DEFAULT_BOARD, seed })
  resetTransientState()
  camera.resetView()
  seedInput.value = game.seed
  clearGame()
  saveGame(game)
  refresh()
}

attachInput(canvas, {
  camera,
  getWheelMode: () => wheelMode,
  onTap: handleTap,
  onFlag: handleFlag,
  onHover: (cell) => {
    hoverCell = cell
    renderer.render(getSnapshot(game), { hover: hoverCell, flagMode })
    updateZoomLabel()
  },
  onGestureStart: resetTransientState,
  onViewChange: refresh,
})

newGameButton.addEventListener('click', () => startNewGame(createSeed()))

applySeedButton.addEventListener('click', () => {
  const seed = seedInput.value.trim() || createSeed()
  startNewGame(seed)
})

seedInput.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return
  const seed = seedInput.value.trim() || createSeed()
  startNewGame(seed)
})

zoomInButton.addEventListener('click', () => changeZoom(1.25))
zoomOutButton.addEventListener('click', () => changeZoom(1 / 1.25))
zoomResetButton.addEventListener('click', resetView)

flagModeButton.addEventListener('click', () => setFlagMode(!flagMode))

wheelModeSelect.value = wheelMode
wheelModeSelect.addEventListener('change', () => {
  wheelMode = wheelModeSelect.value === 'pan' ? 'pan' : 'zoom'
  saveWheelMode(wheelMode)
})

if (game === null) {
  game = createGame({ ...DEFAULT_BOARD, seed: createSeed() })
  saveGame(game)
}
seedInput.value = game.seed
refresh()

const resizeObserver = new ResizeObserver(() => refresh())
if (canvas.parentElement) resizeObserver.observe(canvas.parentElement)

setInterval(() => {
  if (game.status !== GAME_STATUS.PLAYING) return
  updateHud(getSnapshot(game))
}, 250)

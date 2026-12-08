// Mutable game state. Pure JavaScript, no DOM and no storage access.

import {
  CHORD_REASON,
  DEFAULT_BOARD,
  REVEAL_REASON,
  buildMineLayout,
  computeChord,
  computeReveal,
  getNeighborhood,
  inBounds,
  indexOf,
  isSolved,
} from './rules.js'

export const GAME_STATUS = Object.freeze({
  READY: 'ready',
  PLAYING: 'playing',
  WON: 'won',
  LOST: 'lost',
})

const SNAPSHOT_VERSION = 1

function countLand(mask) {
  let count = 0
  for (let index = 0; index < mask.length; index += 1) {
    if (mask[index] === 1) count += 1
  }
  return count
}

function normalizeSeedValue(seed) {
  const text = String(seed ?? '').trim()
  return text || '1'
}

function createResult(overrides = {}) {
  return {
    ok: false,
    reason: '',
    cells: [],
    gained: 0,
    hitMine: false,
    status: GAME_STATUS.READY,
    ...overrides,
  }
}

export function createGame(options = {}) {
  const rows = options.rows ?? DEFAULT_BOARD.rows
  const cols = options.cols ?? DEFAULT_BOARD.cols
  const mask = options.mask ?? null
  const landCells = mask ? countLand(mask) : rows * cols
  const mineCount = options.mineCount ?? DEFAULT_BOARD.mineCount
  const safeCells = Array.isArray(options.safeCells) ? options.safeCells.slice() : []
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 2 || cols < 2) {
    throw new RangeError('rows and cols must be integers greater than one')
  }
  if (!Number.isInteger(mineCount) || mineCount < 0 || mineCount >= landCells) {
    throw new RangeError('mineCount must fit inside the board')
  }

  return {
    rows,
    cols,
    mask,
    landCells,
    mineCount,
    safeCells,
    seed: normalizeSeedValue(options.seed ?? Date.now()),
    status: GAME_STATUS.READY,
    revealed: new Uint8Array(rows * cols),
    flagged: new Uint8Array(rows * cols),
    mines: null,
    adjacent: null,
    firstClick: null,
    explodedIndex: -1,
    revealedCount: 0,
    flagsUsed: 0,
    gainedTotal: 0,
    startedAt: null,
    endedAt: null,
  }
}

// The first click resolves the mine layout and records its safe zone separately.
function resolveMines(game, row, col) {
  const safeZone = getNeighborhood(game.rows, game.cols, row, col).map((cell) => ({
    row: cell.row,
    col: cell.col,
  }))
  const layout = buildMineLayout({
    rows: game.rows,
    cols: game.cols,
    mineCount: game.mineCount,
    seed: game.seed,
    safeZone,
    safeCells: game.safeCells,
    mask: game.mask,
  })
  game.mines = layout.mines
  game.adjacent = layout.adjacent
  game.firstClick = { row, col, safeZone }
  game.startedAt = Date.now()
  game.status = GAME_STATUS.PLAYING
}

export function isFinished(game) {
  return game.status === GAME_STATUS.WON || game.status === GAME_STATUS.LOST
}

export function getElapsed(game, now = Date.now()) {
  if (!game.startedAt) return 0
  const end = game.endedAt ?? now
  return Math.max(0, end - game.startedAt)
}

export function reveal(game, row, col) {
  if (!inBounds(game.rows, game.cols, row, col)) {
    return createResult({ reason: REVEAL_REASON.OUT_OF_BOUNDS, status: game.status })
  }
  if (isFinished(game)) {
    return createResult({ reason: REVEAL_REASON.FINISHED, status: game.status })
  }

  const index = indexOf(game.cols, row, col)
  if (game.mask && game.mask[index] !== 1) {
    return createResult({ reason: REVEAL_REASON.OCEAN, status: game.status })
  }
  if (game.flagged[index]) {
    return createResult({ reason: REVEAL_REASON.FLAGGED, status: game.status })
  }
  if (game.revealed[index]) {
    return createResult({ reason: REVEAL_REASON.ALREADY_REVEALED, status: game.status })
  }

  if (game.status === GAME_STATUS.READY) {
    resolveMines(game, row, col)
  }

  const outcome = computeReveal({
    rows: game.rows,
    cols: game.cols,
    mines: game.mines,
    adjacent: game.adjacent,
    revealed: game.revealed,
    flagged: game.flagged,
    row,
    col,
    mask: game.mask,
  })

  if (outcome.hitMine) {
    game.revealed[index] = 1
    game.revealedCount += 1
    game.explodedIndex = index
    game.status = GAME_STATUS.LOST
    game.endedAt = Date.now()
    return createResult({
      ok: true,
      reason: REVEAL_REASON.MINE,
      cells: outcome.cells,
      hitMine: true,
      status: game.status,
    })
  }

  for (const cellIndex of outcome.cells) {
    game.revealed[cellIndex] = 1
  }
  game.revealedCount += outcome.cells.length
  game.gainedTotal += outcome.cells.length

  const solved = isSolved({
    rows: game.rows,
    cols: game.cols,
    mines: game.mines,
    revealed: game.revealed,
    mask: game.mask,
  })
  if (solved) {
    game.status = GAME_STATUS.WON
    game.endedAt = Date.now()
  } else {
    game.status = GAME_STATUS.PLAYING
  }

  return createResult({
    ok: true,
    reason: REVEAL_REASON.REVEALED,
    cells: outcome.cells,
    gained: outcome.cells.length,
    status: game.status,
  })
}

export function chord(game, row, col) {
  if (!inBounds(game.rows, game.cols, row, col)) {
    return createResult({ reason: CHORD_REASON.OUT_OF_BOUNDS, status: game.status })
  }
  if (isFinished(game)) {
    return createResult({ reason: CHORD_REASON.FINISHED, status: game.status })
  }

  const index = indexOf(game.cols, row, col)
  if (game.mask && game.mask[index] !== 1) {
    return createResult({ reason: CHORD_REASON.OCEAN, status: game.status })
  }
  if (game.flagged[index]) {
    return createResult({ reason: REVEAL_REASON.FLAGGED, status: game.status })
  }
  if (game.status === GAME_STATUS.READY || !game.revealed[index]) {
    return createResult({ reason: CHORD_REASON.NOT_REVEALED, status: game.status })
  }

  const outcome = computeChord({
    rows: game.rows,
    cols: game.cols,
    mines: game.mines,
    adjacent: game.adjacent,
    revealed: game.revealed,
    flagged: game.flagged,
    row,
    col,
    mask: game.mask,
  })
  if (!outcome.ok) {
    return createResult({ reason: outcome.reason, status: game.status })
  }

  if (outcome.hitMine) {
    const mineIndex = outcome.cells[0]
    game.revealed[mineIndex] = 1
    game.revealedCount += 1
    game.explodedIndex = mineIndex
    game.status = GAME_STATUS.LOST
    game.endedAt = Date.now()
    return createResult({
      ok: true,
      reason: CHORD_REASON.MINE,
      cells: outcome.cells,
      hitMine: true,
      status: game.status,
    })
  }

  for (const cellIndex of outcome.cells) {
    game.revealed[cellIndex] = 1
  }
  game.revealedCount += outcome.cells.length
  game.gainedTotal += outcome.cells.length

  const solved = isSolved({
    rows: game.rows,
    cols: game.cols,
    mines: game.mines,
    revealed: game.revealed,
    mask: game.mask,
  })
  if (solved) {
    game.status = GAME_STATUS.WON
    game.endedAt = Date.now()
  }

  return createResult({
    ok: true,
    reason: CHORD_REASON.CHORDED,
    cells: outcome.cells,
    gained: outcome.cells.length,
    status: game.status,
  })
}

export function toggleFlag(game, row, col) {
  if (!inBounds(game.rows, game.cols, row, col)) {
    return { ok: false, reason: REVEAL_REASON.OUT_OF_BOUNDS, flagged: false, flagsUsed: game.flagsUsed }
  }
  const index = indexOf(game.cols, row, col)
  if (game.mask && game.mask[index] !== 1) {
    return { ok: false, reason: REVEAL_REASON.OCEAN, flagged: false, flagsUsed: game.flagsUsed }
  }
  if (isFinished(game)) {
    return {
      ok: false,
      reason: REVEAL_REASON.FINISHED,
      flagged: Boolean(game.flagged[index]),
      flagsUsed: game.flagsUsed,
    }
  }
  if (game.revealed[index]) {
    return { ok: false, reason: 'revealed', flagged: false, flagsUsed: game.flagsUsed }
  }

  game.flagged[index] = game.flagged[index] ? 0 : 1
  game.flagsUsed += game.flagged[index] ? 1 : -1
  return {
    ok: true,
    reason: 'toggled',
    flagged: Boolean(game.flagged[index]),
    flagsUsed: game.flagsUsed,
  }
}

export function getSnapshot(game, now = Date.now()) {
  return {
    rows: game.rows,
    cols: game.cols,
    mask: game.mask,
    landCells: game.landCells,
    mineCount: game.mineCount,
    seed: game.seed,
    status: game.status,
    revealed: game.revealed,
    flagged: game.flagged,
    mines: game.mines,
    adjacent: game.adjacent,
    firstClick: game.firstClick,
    explodedIndex: game.explodedIndex,
    revealedCount: game.revealedCount,
    flagsUsed: game.flagsUsed,
    gainedTotal: game.gainedTotal,
    minesRemaining: game.mineCount - game.flagsUsed,
    elapsedMs: getElapsed(game, now),
  }
}

function collectIndices(flags) {
  const indices = []
  for (let index = 0; index < flags.length; index += 1) {
    if (flags[index]) indices.push(index)
  }
  return indices
}

export function exportGame(game, now = Date.now()) {
  return {
    version: SNAPSHOT_VERSION,
    rows: game.rows,
    cols: game.cols,
    mineCount: game.mineCount,
    seed: game.seed,
    safeCells: Array.isArray(game.safeCells) ? game.safeCells.slice() : [],
    status: game.status,
    firstClick: game.firstClick
      ? {
          row: game.firstClick.row,
          col: game.firstClick.col,
          safeZone: game.firstClick.safeZone.map((cell) => ({ row: cell.row, col: cell.col })),
        }
      : null,
    explodedIndex: game.explodedIndex,
    revealed: collectIndices(game.revealed),
    flagged: collectIndices(game.flagged),
    gainedTotal: game.gainedTotal,
    elapsedMs: getElapsed(game, now),
  }
}

export function importGame(payload, now = Date.now(), options = {}) {
  if (!payload || typeof payload !== 'object' || payload.version !== SNAPSHOT_VERSION) {
    throw new Error('unsupported save format')
  }

  const statuses = Object.values(GAME_STATUS)
  if (!statuses.includes(payload.status)) {
    throw new Error('unknown game status')
  }

  const mask = options.mask ?? null
  const safeCells = Array.isArray(options.safeCells)
    ? options.safeCells
    : Array.isArray(payload.safeCells)
      ? payload.safeCells
      : []
  const game = createGame({
    rows: payload.rows,
    cols: payload.cols,
    mineCount: payload.mineCount,
    seed: payload.seed,
    safeCells,
    mask,
  })
  const total = game.rows * game.cols

  const revealedSet = new Set()
  for (const index of Array.isArray(payload.revealed) ? payload.revealed : []) {
    if (!Number.isInteger(index) || index < 0 || index >= total || revealedSet.has(index)) {
      throw new Error('invalid revealed cell')
    }
    revealedSet.add(index)
    game.revealed[index] = 1
  }

  for (const index of Array.isArray(payload.flagged) ? payload.flagged : []) {
    if (!Number.isInteger(index) || index < 0 || index >= total) {
      throw new Error('invalid flagged cell')
    }
    if (game.revealed[index]) {
      throw new Error('a revealed cell cannot stay flagged')
    }
    game.flagged[index] = 1
  }

  game.revealedCount = revealedSet.size
  game.flagsUsed = collectIndices(game.flagged).length
  game.gainedTotal = Number.isFinite(payload.gainedTotal) ? payload.gainedTotal : 0

  game.status = payload.status
  if (game.status === GAME_STATUS.READY) {
    if (game.revealedCount > 0 || payload.firstClick) {
      throw new Error('a ready game cannot be resolved')
    }
    return game
  }

  const firstClick = payload.firstClick
  if (
    !firstClick ||
    !inBounds(game.rows, game.cols, firstClick.row, firstClick.col)
  ) {
    throw new Error('missing first click')
  }

  const safeZone = getNeighborhood(game.rows, game.cols, firstClick.row, firstClick.col).map(
    (cell) => ({ row: cell.row, col: cell.col }),
  )
  const layout = buildMineLayout({
    rows: game.rows,
    cols: game.cols,
    mineCount: game.mineCount,
    seed: game.seed,
    safeZone,
    safeCells: game.safeCells,
    mask: game.mask,
  })
  game.mines = layout.mines
  game.adjacent = layout.adjacent
  game.firstClick = { row: firstClick.row, col: firstClick.col, safeZone }
  game.explodedIndex = Number.isInteger(payload.explodedIndex) ? payload.explodedIndex : -1

  const elapsedMs = Number.isFinite(payload.elapsedMs) ? Math.max(0, payload.elapsedMs) : 0
  game.startedAt = now - elapsedMs
  game.endedAt = isFinished(game) ? now : null

  return game
}

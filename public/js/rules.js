// Pure game rules for the teaching board. This module never touches the DOM.

export const DEFAULT_BOARD = Object.freeze({
  rows: 10,
  cols: 10,
  mineCount: 12,
})

export const REVEAL_REASON = Object.freeze({
  REVEALED: 'revealed',
  MINE: 'mine',
  FLAGGED: 'flagged',
  ALREADY_REVEALED: 'already-revealed',
  OUT_OF_BOUNDS: 'out-of-bounds',
  OCEAN: 'ocean',
  FINISHED: 'finished',
})

export const CHORD_REASON = Object.freeze({
  CHORDED: 'chorded',
  MINE: 'mine',
  FLAGS_MISMATCH: 'flags-mismatch',
  NOT_REVEALED: 'not-revealed',
  BLANK: 'blank',
  OUT_OF_BOUNDS: 'out-of-bounds',
  OCEAN: 'ocean',
  FINISHED: 'finished',
})

const NEIGHBOR_OFFSETS = Object.freeze([
  [-1, -1],
  [-1, 0],
  [-1, 1],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 0],
  [1, 1],
])

function avalanche(value) {
  let hash = value >>> 0
  hash ^= hash >>> 16
  hash = Math.imul(hash, 0x7feb352d)
  hash ^= hash >>> 15
  hash = Math.imul(hash, 0x846ca68b)
  hash ^= hash >>> 16
  return hash >>> 0
}

// Deterministic 32-bit hash of the area seed.
export function hashSeed(seed) {
  const text = String(seed ?? '').trim() || '1'
  let hash = 2166136261
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return avalanche(hash)
}

// Mine ranking is derived from the seed hash together with the cell coordinates.
export function cellScore(seedHash, row, col) {
  let value = seedHash >>> 0
  value = Math.imul(value ^ ((row + 1) >>> 0), 16777619)
  value = Math.imul(value ^ ((col + 1) >>> 0), 16777619)
  return avalanche(value)
}

export function indexOf(cols, row, col) {
  return row * cols + col
}

export function inBounds(rows, cols, row, col) {
  return (
    Number.isInteger(row) &&
    Number.isInteger(col) &&
    row >= 0 &&
    row < rows &&
    col >= 0 &&
    col < cols
  )
}

// Eight neighbors, clipped at the board edges.
export function getNeighbors(rows, cols, row, col) {
  const neighbors = []
  for (const [rowOffset, colOffset] of NEIGHBOR_OFFSETS) {
    const nextRow = row + rowOffset
    const nextCol = col + colOffset
    if (inBounds(rows, cols, nextRow, nextCol)) {
      neighbors.push({
        row: nextRow,
        col: nextCol,
        index: indexOf(cols, nextRow, nextCol),
      })
    }
  }
  return neighbors
}

// The cell itself plus its eight neighbors. Used for the first-click safe zone.
export function getNeighborhood(rows, cols, row, col) {
  const cells = []
  for (let rowOffset = -1; rowOffset <= 1; rowOffset += 1) {
    for (let colOffset = -1; colOffset <= 1; colOffset += 1) {
      const nextRow = row + rowOffset
      const nextCol = col + colOffset
      if (inBounds(rows, cols, nextRow, nextCol)) {
        cells.push({
          row: nextRow,
          col: nextCol,
          index: indexOf(cols, nextRow, nextCol),
        })
      }
    }
  }
  return cells
}

export function computeAdjacentCounts(rows, cols, mines) {
  const adjacent = new Uint8Array(rows * cols)
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      if (!mines[indexOf(cols, row, col)]) continue
      for (const [rowOffset, colOffset] of NEIGHBOR_OFFSETS) {
        const nextRow = row + rowOffset
        const nextCol = col + colOffset
        if (inBounds(rows, cols, nextRow, nextCol)) {
          adjacent[indexOf(cols, nextRow, nextCol)] += 1
        }
      }
    }
  }
  return adjacent
}

// Builds a deterministic mine layout. Cells covered by the safe zone never hold mines.
// When a mask is provided, only land cells (mask[index] === 1) can hold mines.
// safeCells pins landmark cells as always-safe regardless of the seed.
export function buildMineLayout({
  rows,
  cols,
  mineCount,
  seed,
  safeZone = [],
  safeCells = [],
  mask = null,
}) {
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 1 || cols < 1) {
    throw new RangeError('rows and cols must be positive integers')
  }
  if (!Number.isInteger(mineCount) || mineCount < 0) {
    throw new RangeError('mineCount must be a non-negative integer')
  }

  const total = rows * cols
  const safeIndices = new Set()
  for (const cell of safeZone) {
    if (cell && inBounds(rows, cols, cell.row, cell.col)) {
      safeIndices.add(indexOf(cols, cell.row, cell.col))
    }
  }
  for (const index of safeCells) {
    if (Number.isInteger(index) && index >= 0 && index < total) safeIndices.add(index)
  }
  if (mineCount > total - safeIndices.size) {
    throw new RangeError('mineCount exceeds the number of cells outside the safe zone')
  }

  const isLand = (index) => mask === null || mask[index] === 1
  let available = 0
  for (let index = 0; index < total; index += 1) {
    if (safeIndices.has(index) || !isLand(index)) continue
    available += 1
  }
  if (mineCount > available) {
    throw new RangeError('mineCount exceeds the number of land cells outside the safe zone')
  }

  const mines = new Uint8Array(total)
  if (mineCount > 0) {
    const seedHash = hashSeed(seed)
    const candidates = []
    for (let index = 0; index < total; index += 1) {
      if (safeIndices.has(index) || !isLand(index)) continue
      const row = Math.floor(index / cols)
      const col = index % cols
      candidates.push({ index, score: cellScore(seedHash, row, col) })
    }
    candidates.sort((left, right) => left.score - right.score || left.index - right.index)
    for (let rank = 0; rank < mineCount; rank += 1) {
      mines[candidates[rank].index] = 1
    }
  }

  return {
    rows,
    cols,
    mineCount,
    mines,
    adjacent: computeAdjacentCounts(rows, cols, mines),
  }
}

// One avatar per (country, player): keep only that player's latest conquest so
// a single country never stacks duplicates on the globe.
export function dedupeConquests(regions) {
  const byPlayer = new Map()
  for (const [key, entry] of Object.entries(regions || {})) {
    if (!entry || !entry.conqueror || !Array.isArray(entry.center)) continue
    const isoA2 = key.slice(0, key.indexOf(':'))
    if (!isoA2) continue
    const openId = entry.conqueror.openId
    if (!openId) continue
    const dedupeKey = `${isoA2}:${openId}`
    const at = Number(entry.conqueror.at) || 0
    const existing = byPlayer.get(dedupeKey)
    if (existing && existing.at >= at) continue
    byPlayer.set(dedupeKey, {
      key,
      isoA2,
      regionId: key.slice(isoA2.length + 1),
      openId,
      name: entry.conqueror.name || '玩家',
      avatarUrl: entry.conqueror.avatarUrl || '',
      at,
      lng: entry.center[0],
      lat: entry.center[1],
    })
  }
  return [...byPlayer.values()]
}

// Reveals a cell and flood-fills blank regions with an iterative queue.
// The input arrays are never mutated.
export function computeReveal({
  rows,
  cols,
  mines,
  adjacent,
  revealed,
  flagged,
  row,
  col,
  mask = null,
}) {
  const rejected = { ok: false, reason: '', cells: [], gained: 0, hitMine: false }
  if (!inBounds(rows, cols, row, col)) {
    return { ...rejected, reason: REVEAL_REASON.OUT_OF_BOUNDS }
  }

  const startIndex = indexOf(cols, row, col)
  if (mask && mask[startIndex] !== 1) {
    return { ...rejected, reason: REVEAL_REASON.OCEAN }
  }
  if (flagged[startIndex]) {
    return { ...rejected, reason: REVEAL_REASON.FLAGGED }
  }
  if (revealed[startIndex]) {
    return { ...rejected, reason: REVEAL_REASON.ALREADY_REVEALED }
  }
  if (mines[startIndex]) {
    return {
      ok: true,
      reason: REVEAL_REASON.MINE,
      cells: [startIndex],
      gained: 0,
      hitMine: true,
    }
  }

  const total = rows * cols
  const queued = new Uint8Array(total)
  const queue = new Int32Array(total)
  const cells = []
  let head = 0
  let tail = 0

  queue[tail] = startIndex
  tail += 1
  queued[startIndex] = 1

  while (head < tail) {
    const currentIndex = queue[head]
    head += 1
    cells.push(currentIndex)

    if (adjacent[currentIndex] !== 0) continue

    const currentRow = Math.floor(currentIndex / cols)
    const currentCol = currentIndex % cols
    for (const [rowOffset, colOffset] of NEIGHBOR_OFFSETS) {
      const nextRow = currentRow + rowOffset
      const nextCol = currentCol + colOffset
      if (!inBounds(rows, cols, nextRow, nextCol)) continue
      const nextIndex = indexOf(cols, nextRow, nextCol)
      if (mask && mask[nextIndex] !== 1) continue
      if (
        queued[nextIndex] ||
        revealed[nextIndex] ||
        flagged[nextIndex] ||
        mines[nextIndex]
      ) {
        continue
      }
      queued[nextIndex] = 1
      queue[tail] = nextIndex
      tail += 1
    }
  }

  return {
    ok: true,
    reason: REVEAL_REASON.REVEALED,
    cells,
    gained: cells.length,
    hitMine: false,
  }
}

// Opens all hidden neighbors of a revealed number cell, but only when the
// number of flags around it matches its adjacent mine count.
export function computeChord({
  rows,
  cols,
  mines,
  adjacent,
  revealed,
  flagged,
  row,
  col,
  mask = null,
}) {
  const rejected = { ok: false, reason: '', cells: [], gained: 0, hitMine: false }
  if (!inBounds(rows, cols, row, col)) {
    return { ...rejected, reason: CHORD_REASON.OUT_OF_BOUNDS }
  }

  const startIndex = indexOf(cols, row, col)
  if (mask && mask[startIndex] !== 1) {
    return { ...rejected, reason: CHORD_REASON.OCEAN }
  }
  if (!revealed[startIndex]) {
    return { ...rejected, reason: CHORD_REASON.NOT_REVEALED }
  }
  if (adjacent[startIndex] === 0) {
    return { ...rejected, reason: CHORD_REASON.BLANK }
  }

  const neighbors = getNeighbors(rows, cols, row, col)
  let flagCount = 0
  for (const neighbor of neighbors) {
    if (flagged[neighbor.index]) flagCount += 1
  }
  if (flagCount !== adjacent[startIndex]) {
    return { ...rejected, reason: CHORD_REASON.FLAGS_MISMATCH }
  }

  const total = rows * cols
  const workingRevealed = new Uint8Array(revealed)
  const collectedFlags = new Uint8Array(total)
  const cells = []

  for (const neighbor of neighbors) {
    if (flagged[neighbor.index] || workingRevealed[neighbor.index]) continue
    if (mask && mask[neighbor.index] !== 1) continue
    const outcome = computeReveal({
      rows,
      cols,
      mines,
      adjacent,
      revealed: workingRevealed,
      flagged,
      row: neighbor.row,
      col: neighbor.col,
      mask,
    })
    if (outcome.hitMine) {
      return {
        ok: true,
        reason: CHORD_REASON.MINE,
        cells: [neighbor.index],
        gained: 0,
        hitMine: true,
      }
    }
    for (const cellIndex of outcome.cells) {
      workingRevealed[cellIndex] = 1
      if (collectedFlags[cellIndex]) continue
      collectedFlags[cellIndex] = 1
      cells.push(cellIndex)
    }
  }

  return {
    ok: true,
    reason: CHORD_REASON.CHORDED,
    cells,
    gained: cells.length,
    hitMine: false,
  }
}

// The board is solved when every non-mine land cell has been revealed.
export function isSolved({ rows, cols, mines, revealed, mask = null }) {
  const total = rows * cols
  for (let index = 0; index < total; index += 1) {
    if (mask && mask[index] !== 1) continue
    if (!mines[index] && !revealed[index]) return false
  }
  return true
}

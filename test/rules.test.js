import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildMineLayout,
  computeAdjacentCounts,
  computeReveal,
  getNeighborhood,
  getNeighbors,
  indexOf,
  inBounds,
} from '../public/js/rules.js'

const BOARD = Object.freeze({ rows: 10, cols: 10, mineCount: 12, seed: 'teaching-board' })

function safeZoneAround(board, row, col) {
  return getNeighborhood(board.rows, board.cols, row, col).map((cell) => ({
    row: cell.row,
    col: cell.col,
  }))
}

function countMines(mines) {
  let total = 0
  for (const value of mines) total += value
  return total
}

test('mine layout is determined by the seed and the safe zone', () => {
  const safeZone = safeZoneAround(BOARD, 4, 4)
  const first = buildMineLayout({ ...BOARD, safeZone })
  const second = buildMineLayout({ ...BOARD, safeZone })

  assert.deepEqual([...first.mines], [...second.mines])
  assert.equal(countMines(first.mines), BOARD.mineCount)

  const otherSeed = buildMineLayout({ ...BOARD, seed: 'another-seed', safeZone })
  const changed = [...first.mines].some((value, index) => value !== otherSeed.mines[index])
  assert.equal(changed, true)
})

test('first click and its 3x3 neighborhood never hold mines', () => {
  const positions = [
    [0, 0],
    [0, 9],
    [9, 9],
    [4, 4],
    [3, 8],
  ]

  for (const [row, col] of positions) {
    const safeZone = safeZoneAround(BOARD, row, col)
    const layout = buildMineLayout({ ...BOARD, safeZone })
    assert.equal(countMines(layout.mines), BOARD.mineCount)

    for (const cell of safeZone) {
      assert.equal(layout.mines[indexOf(BOARD.cols, cell.row, cell.col)], 0)
    }

    const result = computeReveal({
      rows: BOARD.rows,
      cols: BOARD.cols,
      mines: layout.mines,
      adjacent: layout.adjacent,
      revealed: new Uint8Array(BOARD.rows * BOARD.cols),
      flagged: new Uint8Array(BOARD.rows * BOARD.cols),
      row,
      col,
    })

    assert.equal(result.ok, true)
    assert.equal(result.hitMine, false)
    assert.ok(result.cells.includes(indexOf(BOARD.cols, row, col)))
    assert.ok(result.gained >= safeZone.length)
  }
})

test('neighbors and safe zones are clipped at the board edges', () => {
  assert.equal(getNeighbors(10, 10, 0, 0).length, 3)
  assert.equal(getNeighbors(10, 10, 0, 5).length, 5)
  assert.equal(getNeighbors(10, 10, 5, 5).length, 8)

  assert.equal(getNeighborhood(10, 10, 0, 0).length, 4)
  assert.equal(getNeighborhood(10, 10, 0, 5).length, 6)
  assert.equal(getNeighborhood(10, 10, 5, 5).length, 9)

  const cornerZone = safeZoneAround(BOARD, 0, 0)
  assert.deepEqual(
    cornerZone.map((cell) => `${cell.row},${cell.col}`).sort(),
    ['0,0', '0,1', '1,0', '1,1'],
  )
})

test('adjacent counts cover the full 0 to 8 range at boundaries', () => {
  const mines = Uint8Array.from([1, 1, 1, 1, 0, 1, 1, 1, 1])
  const adjacent = computeAdjacentCounts(3, 3, mines)

  assert.equal(adjacent[4], 8)
  assert.equal(adjacent[0], 2)
  assert.equal(adjacent[1], 4)
})

test('corner reveal stays in bounds and rejects out-of-range input', () => {
  const safeZone = safeZoneAround(BOARD, 0, 0)
  const layout = buildMineLayout({ ...BOARD, safeZone })
  const result = computeReveal({
    rows: BOARD.rows,
    cols: BOARD.cols,
    mines: layout.mines,
    adjacent: layout.adjacent,
    revealed: new Uint8Array(BOARD.rows * BOARD.cols),
    flagged: new Uint8Array(BOARD.rows * BOARD.cols),
    row: 0,
    col: 0,
  })

  for (const cellIndex of result.cells) {
    const row = Math.floor(cellIndex / BOARD.cols)
    const col = cellIndex % BOARD.cols
    assert.equal(inBounds(BOARD.rows, BOARD.cols, row, col), true)
  }

  const outside = computeReveal({
    rows: BOARD.rows,
    cols: BOARD.cols,
    mines: layout.mines,
    adjacent: layout.adjacent,
    revealed: new Uint8Array(BOARD.rows * BOARD.cols),
    flagged: new Uint8Array(BOARD.rows * BOARD.cols),
    row: -1,
    col: 0,
  })
  assert.equal(outside.ok, false)
  assert.equal(outside.reason, 'out-of-bounds')
})

test('blank expansion uses an iterative queue on a large board', () => {
  const rows = 140
  const cols = 140
  const total = rows * cols
  const layout = buildMineLayout({ rows, cols, mineCount: 0, seed: 'blank-field', safeZone: [] })

  const result = computeReveal({
    rows,
    cols,
    mines: layout.mines,
    adjacent: layout.adjacent,
    revealed: new Uint8Array(total),
    flagged: new Uint8Array(total),
    row: 70,
    col: 70,
  })

  assert.equal(result.ok, true)
  assert.equal(result.hitMine, false)
  assert.equal(result.gained, total)
  assert.equal(result.cells.length, total)
})

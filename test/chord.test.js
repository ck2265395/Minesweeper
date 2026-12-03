import test from 'node:test'
import assert from 'node:assert/strict'

import {
  computeAdjacentCounts,
  computeChord,
  getNeighbors,
  indexOf,
} from '../public/js/rules.js'
import {
  GAME_STATUS,
  chord,
  createGame,
  reveal,
  toggleFlag,
} from '../public/js/state.js'

const CRAFTED = Object.freeze({ rows: 3, cols: 3 })

function craftedBoard() {
  const mines = Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0, 0])
  const adjacent = computeAdjacentCounts(CRAFTED.rows, CRAFTED.cols, mines)
  const revealed = new Uint8Array(9)
  revealed[indexOf(3, 0, 1)] = 1
  const flagged = new Uint8Array(9)
  flagged[0] = 1
  return { mines, adjacent, revealed, flagged }
}

test('chord only opens neighbors when flags match the number', () => {
  const board = craftedBoard()
  const result = computeChord({
    ...CRAFTED,
    ...board,
    row: 0,
    col: 1,
  })

  assert.equal(result.ok, true)
  assert.equal(result.hitMine, false)
  assert.ok(result.gained > 0)
  assert.equal(result.cells.includes(indexOf(3, 0, 0)), false)
})

test('chord is rejected when the flag count does not match', () => {
  const board = craftedBoard()
  board.flagged[0] = 0

  const result = computeChord({
    ...CRAFTED,
    ...board,
    row: 0,
    col: 1,
  })

  assert.equal(result.ok, false)
  assert.equal(result.reason, 'flags-mismatch')
  assert.equal(result.cells.length, 0)
  assert.equal(result.gained, 0)
})

test('wrong flags make a chord hit an unflagged mine', () => {
  const board = craftedBoard()
  board.flagged[0] = 0
  board.flagged[2] = 1

  const result = computeChord({
    ...CRAFTED,
    ...board,
    row: 0,
    col: 1,
  })

  assert.equal(result.ok, true)
  assert.equal(result.hitMine, true)
  assert.deepEqual(result.cells, [indexOf(3, 0, 0)])
})

test('single reveal on a revealed number cell opens nothing else', () => {
  const game = createGame({ rows: 5, cols: 5, mineCount: 3, seed: 'single-click' })
  reveal(game, 2, 2)

  let revealedNumber = -1
  for (let index = 0; index < game.revealed.length; index += 1) {
    if (game.revealed[index] && game.adjacent[index] > 0) {
      revealedNumber = index
      break
    }
  }
  assert.notEqual(revealedNumber, -1)

  const revealedBefore = game.revealedCount
  const gainedBefore = game.gainedTotal
  const result = reveal(
    game,
    Math.floor(revealedNumber / game.cols),
    revealedNumber % game.cols,
  )

  assert.equal(result.reason, 'already-revealed')
  assert.equal(result.gained, 0)
  assert.equal(game.revealedCount, revealedBefore)
  assert.equal(game.gainedTotal, gainedBefore)
})

test('state chord opens neighbors after flags match', () => {
  const game = createGame({ rows: 6, cols: 6, mineCount: 5, seed: 'chord-state' })
  reveal(game, 3, 3)

  let target = null
  for (let index = 0; index < game.revealed.length; index += 1) {
    if (!game.revealed[index] || game.adjacent[index] === 0) continue
    const row = Math.floor(index / game.cols)
    const col = index % game.cols
    const neighbors = getNeighbors(game.rows, game.cols, row, col)
    const hasHiddenSafe = neighbors.some(
      (cell) => !game.mines[cell.index] && !game.revealed[cell.index] && !game.flagged[cell.index],
    )
    if (hasHiddenSafe) {
      target = { row, col, neighbors }
      break
    }
  }
  assert.notEqual(target, null)

  for (const cell of target.neighbors) {
    if (game.mines[cell.index] && !game.flagged[cell.index]) {
      toggleFlag(game, cell.row, cell.col)
    }
  }

  const revealedBefore = game.revealedCount
  const result = chord(game, target.row, target.col)

  assert.equal(result.ok, true)
  assert.equal(result.hitMine, false)
  assert.ok(result.gained > 0)
  assert.ok(game.revealedCount > revealedBefore)
  assert.ok([GAME_STATUS.PLAYING, GAME_STATUS.WON].includes(game.status))
})

test('state chord without matching flags is a no-op', () => {
  const game = createGame({ rows: 5, cols: 5, mineCount: 3, seed: 'chord-mismatch' })
  reveal(game, 2, 2)

  let target = null
  for (let index = 0; index < game.revealed.length; index += 1) {
    if (game.revealed[index] && game.adjacent[index] > 0) {
      target = {
        row: Math.floor(index / game.cols),
        col: index % game.cols,
      }
      break
    }
  }
  assert.notEqual(target, null)

  const revealedBefore = game.revealedCount
  const result = chord(game, target.row, target.col)

  assert.equal(result.ok, false)
  assert.equal(result.reason, 'flags-mismatch')
  assert.equal(game.revealedCount, revealedBefore)
})

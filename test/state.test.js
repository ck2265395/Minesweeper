import test from 'node:test'
import assert from 'node:assert/strict'

import {
  GAME_STATUS,
  createGame,
  exportGame,
  getSnapshot,
  importGame,
  reveal,
  toggleFlag,
} from '../public/js/state.js'
import { indexOf, inBounds } from '../public/js/rules.js'

const BOARD = Object.freeze({ rows: 10, cols: 10, mineCount: 12, seed: 'state-board' })

test('first click records its safe zone separately and opens the board', () => {
  const game = createGame(BOARD)
  const result = reveal(game, 4, 4)

  assert.equal(result.ok, true)
  assert.equal(result.hitMine, false)
  assert.equal(game.firstClick.row, 4)
  assert.equal(game.firstClick.col, 4)
  assert.equal(game.firstClick.safeZone.length, 9)

  for (const cell of game.firstClick.safeZone) {
    assert.equal(game.mines[indexOf(game.cols, cell.row, cell.col)], 0)
  }

  assert.ok(result.gained >= 9)
  assert.equal(game.gainedTotal, result.gained)
  assert.ok([GAME_STATUS.PLAYING, GAME_STATUS.WON].includes(game.status))
})

test('first click at a corner clips the safe zone to four cells', () => {
  const game = createGame({ ...BOARD, seed: 'corner-board' })
  const result = reveal(game, 0, 0)

  assert.equal(result.ok, true)
  assert.equal(game.firstClick.safeZone.length, 4)
  assert.deepEqual(
    game.firstClick.safeZone.map((cell) => `${cell.row},${cell.col}`).sort(),
    ['0,0', '0,1', '1,0', '1,1'],
  )

  for (const cell of game.firstClick.safeZone) {
    assert.equal(game.mines[indexOf(game.cols, cell.row, cell.col)], 0)
    assert.equal(inBounds(game.rows, game.cols, cell.row, cell.col), true)
  }
})

test('repeated reveals never produce extra gain', () => {
  const game = createGame({ ...BOARD, seed: 'repeat-board' })
  const first = reveal(game, 5, 5)
  const scoreAfterFirst = game.gainedTotal
  const revealedAfterFirst = game.revealedCount

  assert.equal(first.ok, true)
  assert.ok(first.gained > 0)

  for (const cellIndex of first.cells) {
    const row = Math.floor(cellIndex / game.cols)
    const col = cellIndex % game.cols
    const repeated = reveal(game, row, col)
    assert.equal(repeated.ok, false)
    assert.equal(repeated.reason, 'already-revealed')
    assert.equal(repeated.gained, 0)
  }

  assert.equal(game.gainedTotal, scoreAfterFirst)
  assert.equal(game.revealedCount, revealedAfterFirst)
})

test('flagged cells stay shut and can be toggled', () => {
  const game = createGame({ ...BOARD, seed: 'flag-board' })
  const flaggedIndex = indexOf(game.cols, 0, 1)

  const flag = toggleFlag(game, 0, 1)
  assert.equal(flag.ok, true)
  assert.equal(flag.flagged, true)
  assert.equal(game.status, GAME_STATUS.READY)

  const blocked = reveal(game, 0, 1)
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'flagged')
  assert.equal(game.revealedCount, 0)

  const first = reveal(game, 0, 0)
  assert.equal(first.ok, true)
  assert.equal(game.flagged[flaggedIndex], 1)
  assert.equal(game.revealed[flaggedIndex], 0)
  assert.equal(first.cells.includes(flaggedIndex), false)

  const unflag = toggleFlag(game, 0, 1)
  assert.equal(unflag.ok, true)
  assert.equal(unflag.flagged, false)

  const opened = reveal(game, 0, 1)
  assert.equal(opened.ok, true)
  assert.equal(opened.hitMine, false)
  assert.equal(game.revealed[flaggedIndex], 1)
})

test('revealing every safe cell marks the game as won', () => {
  const game = createGame({ rows: 5, cols: 5, mineCount: 3, seed: 'complete-board' })
  reveal(game, 2, 2)

  for (let index = 0; index < game.rows * game.cols; index += 1) {
    if (game.mines[index] || game.revealed[index]) continue
    const result = reveal(game, Math.floor(index / game.cols), index % game.cols)
    assert.equal(result.hitMine, false)
  }

  assert.equal(game.status, GAME_STATUS.WON)
  assert.equal(game.revealedCount, 25 - 3)

  const afterWin = reveal(game, 0, 0)
  assert.equal(afterWin.ok, false)
  assert.equal(afterWin.reason, 'finished')
})

test('revealing a mine ends the game and flags remain separate', () => {
  const game = createGame({ ...BOARD, seed: 'mine-board' })
  reveal(game, 5, 5)

  let mineIndex = -1
  for (let index = 0; index < game.mines.length; index += 1) {
    if (game.mines[index] && !game.revealed[index]) {
      mineIndex = index
      break
    }
  }
  assert.notEqual(mineIndex, -1)

  const revealedBeforeMine = game.revealedCount
  const result = reveal(game, Math.floor(mineIndex / game.cols), mineIndex % game.cols)
  assert.equal(result.ok, true)
  assert.equal(result.hitMine, true)
  assert.equal(game.status, GAME_STATUS.LOST)
  assert.equal(game.revealedCount, revealedBeforeMine + 1)
})

test('saved games restore the same seed, safe zone, and cells', () => {
  const game = createGame({ ...BOARD, seed: 'restore-board' })
  reveal(game, 3, 3)
  toggleFlag(game, 9, 9)

  const restored = importGame(exportGame(game))
  const snapshot = getSnapshot(restored)

  assert.equal(restored.seed, game.seed)
  assert.equal(restored.status, game.status)
  assert.deepEqual(restored.firstClick.safeZone, game.firstClick.safeZone)
  assert.deepEqual([...snapshot.revealed], [...game.revealed])
  assert.deepEqual([...snapshot.flagged], [...game.flagged])
  assert.deepEqual([...restored.mines], [...game.mines])
})

// Authoritative shared-world game service. Every reveal, flag and chord is
// decided here with the same engine the browser uses, then persisted with the
// acting player and action id for auditability.

import {
  GAME_STATUS,
  chord,
  createGame,
  exportGame,
  getSnapshot,
  importGame,
  reveal,
  toggleFlag,
} from '../public/js/state.js'
import { defaultMineCount, defaultSeed } from './region-data.js'

const ACTIONS = new Set(['reveal', 'flag', 'chord'])
const ACTION_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
const SEED_PATTERN = /^[\w .:-]{1,64}$/
const FINISHED = new Set([GAME_STATUS.WON, GAME_STATUS.LOST])

function keyOf(isoA2, regionId) {
  return `${isoA2}:${regionId}`
}

function collectIndices(flags) {
  const indices = []
  if (!flags) return indices
  for (let index = 0; index < flags.length; index += 1) {
    if (flags[index]) indices.push(index)
  }
  return indices
}

function fail(status, reason) {
  return { ok: false, status, reason }
}

export function createGameService({ store, regionLoader, adminEmails, now = () => Date.now() }) {
  const adminSet = adminEmails instanceof Set ? adminEmails : new Set(adminEmails || [])

  function isAdmin(player) {
    const email = player && player.email ? String(player.email).toLowerCase() : ''
    return Boolean(email && adminSet.has(email))
  }

  function freshGame(regionData, isoA2, regionId, seed) {
    return createGame({
      rows: regionData.grid.rows,
      cols: regionData.grid.cols,
      mineCount: defaultMineCount(regionData.landCells),
      seed: seed || defaultSeed(isoA2, regionId),
      mask: regionData.mask,
    })
  }

  function restoreGame(record, regionData) {
    const game = importGame(record.game, now(), { mask: regionData.mask })
    game.startedAt = Number.isFinite(record.startedAt) ? record.startedAt : null
    game.endedAt = Number.isFinite(record.endedAt) ? record.endedAt : null
    if (game.status === GAME_STATUS.READY) {
      game.startedAt = null
      game.endedAt = null
    }
    return game
  }

  function loadGame(key, regionData, isoA2, regionId) {
    const existing = store.state.regions[key]
    if (!existing) return { record: null, game: freshGame(regionData, isoA2, regionId) }
    try {
      return { record: existing, game: restoreGame(existing, regionData) }
    } catch (error) {
      // A stale or corrupt region save should never block the shared world.
      delete store.state.regions[key]
      store.touch()
      return { record: null, game: freshGame(regionData, isoA2, regionId) }
    }
  }

  function displaySnapshot(record, game, regionData, isoA2, regionId, at) {
    const snapshot = getSnapshot(game, at)
    const minesVisible = FINISHED.has(game.status)
    const adjacent = {}
    if (snapshot.adjacent) {
      for (let index = 0; index < snapshot.adjacent.length; index += 1) {
        if (snapshot.revealed[index]) adjacent[index] = snapshot.adjacent[index]
      }
    }
    return {
      isoA2,
      regionId,
      rows: snapshot.rows,
      cols: snapshot.cols,
      landCells: snapshot.landCells,
      mineCount: snapshot.mineCount,
      seed: snapshot.seed,
      status: snapshot.status,
      revealed: collectIndices(snapshot.revealed),
      flagged: collectIndices(snapshot.flagged),
      adjacent,
      mines: minesVisible ? collectIndices(snapshot.mines) : null,
      firstClick: snapshot.firstClick ? { row: snapshot.firstClick.row, col: snapshot.firstClick.col } : null,
      explodedIndex: snapshot.explodedIndex,
      revealedCount: snapshot.revealedCount,
      flagsUsed: snapshot.flagsUsed,
      gainedTotal: snapshot.gainedTotal,
      minesRemaining: snapshot.minesRemaining,
      elapsedMs: snapshot.elapsedMs,
      startedAt: game.startedAt,
      endedAt: game.endedAt,
      serverTime: at,
      operators: record ? record.operators || {} : {},
      updatedAt: record ? record.updatedAt : at,
    }
  }

  async function getGame({ player, isoA2, regionId }) {
    const regionData = await regionLoader.getRegion(isoA2, regionId)
    if (!regionData) return fail(404, 'unknown-region')
    const key = keyOf(isoA2, regionId)
    const { record, game } = loadGame(key, regionData, isoA2, regionId)
    return {
      ok: true,
      snapshot: displaySnapshot(record, game, regionData, isoA2, regionId, now()),
      player: player ? publicPlayer(player) : null,
    }
  }

  async function applyAction({ player, isoA2, regionId, action, row, col, actionId }) {
    if (!player || !player.openId) return fail(401, 'login-required')
    if (!ACTIONS.has(action)) return fail(400, 'invalid-action')
    if (typeof actionId !== 'string' || !ACTION_ID_PATTERN.test(actionId)) {
      return fail(400, 'invalid-action-id')
    }
    const regionData = await regionLoader.getRegion(isoA2, regionId)
    if (!regionData) return fail(404, 'unknown-region')

    const rows = regionData.grid.rows
    const cols = regionData.grid.cols
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0 || row >= rows || col >= cols) {
      return fail(400, 'out-of-bounds')
    }
    const index = row * cols + col
    if (regionData.mask[index] !== 1) return fail(409, 'ocean')

    const key = keyOf(isoA2, regionId)
    const at = now()

    // Replaying a known action id returns the current world without granting
    // the same cells twice. This makes retries safe after a dropped response.
    if (store.hasAction(actionId)) {
      const { record, game } = loadGame(key, regionData, isoA2, regionId)
      return {
        ok: true,
        replayed: true,
        result: { ok: true, reason: 'replayed', cells: [], gained: 0, hitMine: false, status: game.status },
        snapshot: displaySnapshot(record, game, regionData, isoA2, regionId, at),
      }
    }

    const { record: existingRecord, game } = loadGame(key, regionData, isoA2, regionId)
    if (FINISHED.has(game.status)) return fail(409, 'finished')

    let outcome
    let affected
    if (action === 'reveal') {
      outcome = reveal(game, row, col)
      affected = outcome.cells
    } else if (action === 'chord') {
      outcome = chord(game, row, col)
      affected = outcome.cells
    } else {
      outcome = toggleFlag(game, row, col)
      affected = [index]
    }

    if (!outcome.ok) return fail(409, outcome.reason || 'rejected')

    const playerRecord = store.ensurePlayer(player)
    const record = existingRecord || {
      isoA2,
      regionId,
      seed: game.seed,
      mineCount: game.mineCount,
      landCells: regionData.landCells,
      game: null,
      startedAt: null,
      endedAt: null,
      status: GAME_STATUS.READY,
      revealedCount: 0,
      operators: {},
      bestMs: null,
      winnerOpenId: null,
      createdAt: at,
      updatedAt: at,
    }

    const operator = { playerId: player.openId, actionId, action, at }
    for (const cellIndex of affected) {
      record.operators[cellIndex] = operator
    }
    if (action === 'flag') {
      record.operators[index] = { ...operator, action: outcome.flagged ? 'flag' : 'unflag' }
    }

    if (outcome.gained > 0) playerRecord.reveals = (playerRecord.reveals || 0) + outcome.gained
    if (action === 'flag') playerRecord.flagToggles = (playerRecord.flagToggles || 0) + 1

    if (game.status === GAME_STATUS.WON) {
      const elapsed = Math.max(0, (game.endedAt || at) - (game.startedAt || at))
      record.bestMs = record.bestMs === null ? elapsed : Math.min(record.bestMs, elapsed)
      record.winnerOpenId = player.openId
      const best = playerRecord.bestByRegion[key]
      playerRecord.bestByRegion[key] = best === undefined ? elapsed : Math.min(best, elapsed)
      playerRecord.wins = (playerRecord.wins || 0) + 1
    }

    record.game = exportGame(game, at)
    record.seed = game.seed
    record.status = game.status
    record.startedAt = game.startedAt
    record.endedAt = game.endedAt
    record.revealedCount = game.revealedCount
    record.updatedAt = at

    store.state.regions[key] = record
    store.rememberAction(actionId)
    store.touch()

    return {
      ok: true,
      replayed: false,
      result: {
        ok: true,
        reason: outcome.reason || 'applied',
        cells: affected,
        gained: outcome.gained || 0,
        hitMine: Boolean(outcome.hitMine),
        flagged: action === 'flag' ? Boolean(outcome.flagged) : undefined,
        flagsUsed: outcome.flagsUsed,
        status: game.status,
      },
      snapshot: displaySnapshot(record, game, regionData, isoA2, regionId, at),
      player: publicPlayer(playerRecord),
    }
  }

  async function resetRegion({ player, isoA2, regionId, seed }) {
    if (!isAdmin(player)) return fail(403, 'admin-required')
    const regionData = await regionLoader.getRegion(isoA2, regionId)
    if (!regionData) return fail(404, 'unknown-region')
    const nextSeed = typeof seed === 'string' && SEED_PATTERN.test(seed) ? seed : undefined
    const key = keyOf(isoA2, regionId)
    delete store.state.regions[key]
    store.touch()
    const game = freshGame(regionData, isoA2, regionId, nextSeed)
    return {
      ok: true,
      snapshot: displaySnapshot(null, game, regionData, isoA2, regionId, now()),
    }
  }

  function getWorld(player) {
    const regions = {}
    for (const [key, record] of Object.entries(store.state.regions)) {
      if (!record || !record.status) continue
      const landCells = Number(record.landCells) || 0
      const revealedCount = Number(record.revealedCount) || 0
      regions[key] = {
        status: record.status,
        seed: record.seed,
        landCells,
        revealedCount,
        revealedPct: landCells > 0 ? Math.min(100, Math.round((revealedCount / landCells) * 100)) : 0,
        bestMs: Number.isFinite(record.bestMs) ? record.bestMs : null,
        updatedAt: record.updatedAt,
      }
    }
    return {
      updatedAt: store.state.updatedAt,
      regions,
      player: player ? publicPlayer(player) : null,
    }
  }

  function publicPlayer(playerRecord) {
    return {
      openId: playerRecord.openId,
      email: playerRecord.email || '',
      name: playerRecord.name,
      avatarUrl: playerRecord.avatarUrl,
      isAdmin: isAdmin(playerRecord),
      wins: playerRecord.wins || 0,
      reveals: playerRecord.reveals || 0,
      flagToggles: playerRecord.flagToggles || 0,
      bestByRegion: playerRecord.bestByRegion || {},
    }
  }

  return { getWorld, getGame, applyAction, resetRegion, isAdmin, publicPlayer }
}

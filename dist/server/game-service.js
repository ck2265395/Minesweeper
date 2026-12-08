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
import { isSolved } from '../public/js/rules.js'
import {
  landmarksForRegion,
  projectToCell,
  snapToLand,
} from '../public/js/landmarks.js'
import { ACTION_HISTORY_LIMIT } from './world-state.js'
import { defaultMineCount, defaultSeed } from './region-data.js'

const ACTIONS = new Set(['reveal', 'flag', 'chord'])
const ACTION_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
const SEED_PATTERN = /^[\w .:-]{1,64}$/
const NAME_MAX_LENGTH = 24
const AVATAR_DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/
const AVATAR_MAX_LENGTH = 200 * 1024
const FINISHED = new Set([GAME_STATUS.WON, GAME_STATUS.LOST])
const REVEAL_ACTIONS = new Set(['reveal', 'chord'])
const ROLLBACK_ACTION_LIMIT = 5
const HIT_PENALTY = 20
const WIN_BONUS = 50
const MEMORY_TITLE_MAX = 36
const MEMORY_BODY_MAX = 240
const MEMORY_BADGE_MAX = 12
const GUEST_OPEN_ID = 'guest'

function keyOf(isoA2, regionId) {
  return `${isoA2}:${regionId}`
}

function gridCenter(grid) {
  const bbox = grid && Array.isArray(grid.bboxDeg) ? grid.bboxDeg : null
  if (!bbox || bbox.length < 4) return null
  return [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2]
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

function charCount(text) {
  return Array.from(text).length
}

function readMemoryText(value, max, { required = false } = {}) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (required && !text) return { ok: false }
  if (charCount(text) > max) return { ok: false }
  return { ok: true, text }
}

function landmarkCells(isoA2, regionId, regionData) {
  return landmarksForRegion(isoA2, regionId, regionData.grid, regionData.mask)
}

function countContributed(record, openId) {
  let count = 0
  for (const entry of Object.values(record.operators || {})) {
    if (entry && entry.playerId === openId && REVEAL_ACTIONS.has(entry.action)) count += 1
  }
  return count
}

// Removes the current action's cells plus the player's most recent successful
// actions in this region, keeping every cell still owned by someone else. Flags
// in the region are cleared, then the finish state is recomputed from the board.
function rollbackOnHit({ record, game, playerOpenId, playerRecord, actionId, key, at }) {
  function removeCells(predicate) {
    let removed = 0
    for (const cellIndex of Object.keys(record.operators)) {
      const entry = record.operators[cellIndex]
      if (!entry || !game.revealed[cellIndex]) continue
      if (!predicate(entry)) continue
      game.revealed[cellIndex] = 0
      delete record.operators[cellIndex]
      removed += 1
    }
    return removed
  }

  const currentRemoved = removeCells(
    (entry) => entry.playerId === playerOpenId && entry.actionId === actionId,
  )

  const history = Array.isArray(playerRecord.actionHistory) ? playerRecord.actionHistory : []
  const candidates = history.filter((entry) => entry && entry.key === key).slice(-ROLLBACK_ACTION_LIMIT)
  const usedActionIds = new Set()
  let historyRemoved = 0
  for (const entry of candidates) {
    const removed = removeCells(
      (op) => op.playerId === playerOpenId && op.actionId === entry.actionId,
    )
    historyRemoved += removed
    usedActionIds.add(entry.actionId)
  }
  playerRecord.actionHistory = history.filter(
    (entry) => !usedActionIds.has(entry && entry.actionId),
  )

  let clearedFlags = 0
  for (let index = 0; index < game.flagged.length; index += 1) {
    if (!game.flagged[index]) continue
    game.flagged[index] = 0
    clearedFlags += 1
    const operator = record.operators[index]
    if (operator && (operator.action === 'flag' || operator.action === 'unflag')) {
      delete record.operators[index]
    }
  }
  game.flagsUsed = 0

  const totalRemoved = currentRemoved + historyRemoved
  game.revealedCount = Math.max(0, game.revealedCount - totalRemoved)
  game.gainedTotal = Math.max(0, game.gainedTotal - historyRemoved)
  playerRecord.reveals = Math.max(0, (Number(playerRecord.reveals) || 0) - historyRemoved)

  game.explodedIndex = -1
  const solved = isSolved({
    rows: game.rows,
    cols: game.cols,
    mines: game.mines,
    revealed: game.revealed,
    mask: game.mask,
  })
  game.status = solved ? GAME_STATUS.WON : GAME_STATUS.PLAYING
  game.endedAt = solved ? at : null

  return { removed: totalRemoved, historyRemoved, clearedFlags }
}

function rememberSuccess(playerRecord, entry) {
  const history = Array.isArray(playerRecord.actionHistory) ? playerRecord.actionHistory : []
  history.push(entry)
  playerRecord.actionHistory = history.slice(-ACTION_HISTORY_LIMIT)
}

export function createGameService({
  store,
  regionLoader,
  adminEmails,
  presence = null,
  now = () => Date.now(),
}) {
  const adminSet = adminEmails instanceof Set ? adminEmails : new Set(adminEmails || [])

  function isAdmin(player) {
    const email = player && player.email ? String(player.email).toLowerCase() : ''
    return Boolean(email && adminSet.has(email))
  }

  function scoreOf(record) {
    const wins = Number(record.wins) || 0
    const reveals = Number(record.reveals) || 0
    const hits = Number(record.hits) || 0
    return Math.max(0, wins * WIN_BONUS + reveals - hits * HIT_PENALTY)
  }

  function comparePlayers(a, b) {
    const scoreDelta = scoreOf(b) - scoreOf(a)
    if (scoreDelta !== 0) return scoreDelta
    const revealDelta = (Number(b.reveals) || 0) - (Number(a.reveals) || 0)
    if (revealDelta !== 0) return revealDelta
    return String(a.openId).localeCompare(String(b.openId))
  }

  function rankOf(openId) {
    const ranked = Object.values(store.state.players).sort(comparePlayers)
    const index = ranked.findIndex((item) => item.openId === openId)
    return index < 0 ? null : index + 1
  }

  // Older won regions have no conqueror snapshot; reconstruct it from the cell
  // operators so the honour display never stays empty.
  function conquerorOf(record) {
    if (!record || record.status !== GAME_STATUS.WON) return null
    if (record.conqueror && record.conqueror.openId) return record.conqueror
    const counts = new Map()
    for (const entry of Object.values(record.operators || {})) {
      if (!entry || !REVEAL_ACTIONS.has(entry.action)) continue
      counts.set(entry.playerId, (counts.get(entry.playerId) || 0) + 1)
    }
    let bestId = null
    let bestCount = 0
    for (const [openId, count] of counts) {
      if (count > bestCount) {
        bestId = openId
        bestCount = count
      }
    }
    if (!bestId) return null
    const profile = store.state.players[bestId]
    record.conqueror = {
      openId: bestId,
      name: profile ? profile.name : '玩家',
      avatarUrl: profile ? profile.avatarUrl || '' : '',
      at: Number(record.endedAt) || Number(record.updatedAt) || now(),
      inferred: true,
    }
    store.touch()
    return record.conqueror
  }

  function operatorProfiles(operators) {
    const profiles = {}
    for (const entry of Object.values(operators || {})) {
      if (!entry || !entry.playerId || profiles[entry.playerId]) continue
      const player = store.state.players[entry.playerId]
      profiles[entry.playerId] = {
        name: player ? player.name : '玩家',
        avatarUrl: player ? player.avatarUrl || '' : '',
      }
    }
    return profiles
  }

  function displayLandmarks(isoA2, regionId, regionData, game) {
    return landmarkCells(isoA2, regionId, regionData).map((landmark) => ({
      ...landmark,
      discovered: game.revealed[landmark.cellIndex] === 1,
    }))
  }

  function ownerInfo(key) {
    const owner = presence ? presence.operatorOf(key) : null
    if (!owner) return null
    const record = store.state.players[owner.openId]
    return {
      openId: owner.openId,
      name: record ? record.name : '玩家',
      avatarUrl: record ? record.avatarUrl || '' : '',
    }
  }

  function freshGame(regionData, isoA2, regionId, seed) {
    return createGame({
      rows: regionData.grid.rows,
      cols: regionData.grid.cols,
      mineCount: defaultMineCount(regionData.landCells),
      seed: seed || defaultSeed(isoA2, regionId),
      safeCells: landmarkCells(isoA2, regionId, regionData).map((landmark) => landmark.cellIndex),
      mask: regionData.mask,
    })
  }

  function restoreGame(record, regionData) {
    const savedSafeCells = record.game && Array.isArray(record.game.safeCells) ? record.game.safeCells : []
    const game = importGame(record.game, now(), { mask: regionData.mask, safeCells: savedSafeCells })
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
    const operators = record ? record.operators || {} : {}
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
      operators,
      profiles: operatorProfiles(operators),
      operator: ownerInfo(keyOf(isoA2, regionId)),
      conqueror: record ? conquerorOf(record) : null,
      memory:
        (record && record.memory) ||
        (store.state.memories && store.state.memories[keyOf(isoA2, regionId)]) ||
        null,
      landmarks: displayLandmarks(isoA2, regionId, regionData, game),
      lastSweptAt: record ? Number(record.lastSweptAt) || 0 : 0,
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

    // Occupancy is decided here, never by the browser: a spectator cannot
    // reveal, flag or chord a region someone else is operating.
    const owner = presence ? presence.operatorOf(key) : null
    if (owner && owner.openId !== player.openId) return fail(403, 'not-operator')

    const { record: existingRecord, game } = loadGame(key, regionData, isoA2, regionId)
    if (FINISHED.has(game.status)) return fail(409, 'finished')

    const beforeStatus = game.status
    const beforeRevealed = new Set(collectIndices(game.revealed))
    const beforeFlags = new Set(collectIndices(game.flagged))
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

    if (presence) {
      presence.claim({ openId: player.openId, key })
      presence.touch({ openId: player.openId, key })
    }

    const playerRecord = store.ensurePlayer(player)
    const record = existingRecord || {
      isoA2,
      regionId,
      center: gridCenter(regionData.grid),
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
      conqueror: null,
      memory: null,
      lastSweptAt: 0,
      createdAt: at,
      updatedAt: at,
    }

    const operator = { playerId: player.openId, actionId, action, at }
    for (const cellIndex of affected) {
      record.operators[cellIndex] = operator
    }
    if (action === 'flag') {
      record.operators[index] = { ...operator, action: outcome.flagged ? 'flag' : 'unflag' }
      playerRecord.flagToggles = (playerRecord.flagToggles || 0) + 1
    }
    playerRecord.lastActionByRegion = playerRecord.lastActionByRegion || {}
    playerRecord.lastActionByRegion[key] = at
    record.lastSweptAt = at

    let rollback = null
    if (REVEAL_ACTIONS.has(action)) {
      if (outcome.hitMine) {
        playerRecord.hits = (playerRecord.hits || 0) + 1
        rollback = rollbackOnHit({
          record,
          game,
          playerOpenId: player.openId,
          playerRecord,
          actionId,
          key,
          at,
        })
      } else if (outcome.gained > 0) {
        playerRecord.reveals = (playerRecord.reveals || 0) + outcome.gained
        rememberSuccess(playerRecord, {
          actionId,
          isoA2,
          regionId,
          key,
          cells: affected.slice(),
          gained: outcome.gained,
          at,
        })
      }
    }

    if (game.status === GAME_STATUS.WON && beforeStatus !== GAME_STATUS.WON) {
      const elapsed = Math.max(0, (game.endedAt || at) - (game.startedAt || at))
      record.bestMs = record.bestMs === null ? elapsed : Math.min(record.bestMs, elapsed)
      record.winnerOpenId = player.openId
      const best = playerRecord.bestByRegion[key]
      playerRecord.bestByRegion[key] = best === undefined ? elapsed : Math.min(best, elapsed)
      playerRecord.wins = (playerRecord.wins || 0) + 1
      record.conqueror = {
        openId: player.openId,
        name: playerRecord.name,
        avatarUrl: playerRecord.avatarUrl || '',
        at: game.endedAt || at,
      }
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

    // Live feed: a hit mine and a finished region each produce exactly one
    // unique broadcast item. The same payload is written to the shared store
    // and forwarded to every SSE client.
    const feed = []
    if (outcome.hitMine) {
      feed.push(
        store.appendFeed({
          id: `hit:${actionId}`,
          type: 'hit',
          openId: player.openId,
          name: playerRecord.name,
          avatarUrl: playerRecord.avatarUrl || '',
          isoA2,
          regionId,
          at,
        }),
      )
    }
    if (game.status === GAME_STATUS.WON && beforeStatus !== GAME_STATUS.WON) {
      feed.push(
        store.appendFeed({
          id: `conquest:${actionId}`,
          type: 'conquest',
          openId: player.openId,
          name: playerRecord.name,
          avatarUrl: playerRecord.avatarUrl || '',
          isoA2,
          regionId,
          at,
        }),
      )
    }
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
        rolledBack: rollback ? rollback.removed : 0,
        clearedFlags: rollback ? rollback.clearedFlags : 0,
        flagged: action === 'flag' ? Boolean(outcome.flagged) : undefined,
        flagsUsed: game.flagsUsed,
        status: game.status,
      },
      snapshot: displaySnapshot(record, game, regionData, isoA2, regionId, at),
      player: publicPlayer(playerRecord),
      feed: feed.filter(Boolean),
      patch: buildActionPatch({
        record,
        game,
        key,
        isoA2,
        regionId,
        playerRecord,
        beforeRevealed,
        beforeFlags,
        at,
      }),
    }
  }

  // Compact per-action delta: only changed cells, the acting player's stats and
  // the region summary. Clients merge it by the global commit sequence so a
  // normal move never rebroadcasts the whole map.
  function buildActionPatch({
    record,
    game,
    key,
    isoA2,
    regionId,
    playerRecord,
    beforeRevealed,
    beforeFlags,
    at,
  }) {
    const afterRevealed = new Set(collectIndices(game.revealed))
    const afterFlags = new Set(collectIndices(game.flagged))
    const revealed = [...afterRevealed].filter((index) => !beforeRevealed.has(index))
    const removed = [...beforeRevealed].filter((index) => !afterRevealed.has(index))
    const flagsAdded = [...afterFlags].filter((index) => !beforeFlags.has(index))
    const flagsRemoved = [...beforeFlags].filter((index) => !afterFlags.has(index))
    const changed = new Set([...revealed, ...removed, ...flagsAdded, ...flagsRemoved])
    const adjacent = {}
    for (const index of revealed) adjacent[index] = game.adjacent[index]
    const operators = {}
    for (const index of changed) operators[index] = record.operators[index] || null
    return {
      type: 'region',
      key,
      isoA2,
      regionId,
      region: record,
      players: { [playerRecord.openId]: playerRecord },
      changes: {
        revealed,
        removed,
        flagsAdded,
        flagsRemoved,
        adjacent,
        operators,
      },
      summary: {
        status: game.status,
        revealedCount: game.revealedCount,
        flagsUsed: game.flagsUsed,
        gainedTotal: game.gainedTotal,
        minesRemaining: game.minesRemaining,
        startedAt: game.startedAt,
        endedAt: game.endedAt,
        mines: FINISHED.has(game.status) ? collectIndices(game.mines) : null,
        conqueror: record.conqueror || null,
        memory: record.memory || null,
        lastSweptAt: at,
        updatedAt: record.updatedAt,
      },
    }
  }

  async function resetRegion({ player, isoA2, regionId, seed }) {
    if (!isAdmin(player)) return fail(403, 'admin-required')
    const regionData = await regionLoader.getRegion(isoA2, regionId)
    if (!regionData) return fail(404, 'unknown-region')
    const nextSeed = typeof seed === 'string' && SEED_PATTERN.test(seed) ? seed : undefined
    const key = keyOf(isoA2, regionId)
    const previous = store.state.regions[key]
    if (previous && previous.memory) store.rememberMemory(key, previous.memory)
    delete store.state.regions[key]
    store.touch()
    const game = freshGame(regionData, isoA2, regionId, nextSeed)
    return {
      ok: true,
      snapshot: displaySnapshot(null, game, regionData, isoA2, regionId, now()),
      patch: {
        type: 'region',
        key,
        isoA2,
        regionId,
        region: null,
        players: {},
        summary: null,
      },
    }
  }

  // Admin-only full reset: regenerate every region, clear every score and the
  // live feed, but keep player identities, their current operator eligibility
  // (presence is untouched) and the region memories they left behind.
  function resetAll({ player }) {
    if (!isAdmin(player)) return fail(403, 'admin-required')
    const at = now()
    const memories = {}
    for (const [key, record] of Object.entries(store.state.regions)) {
      if (record && record.memory) memories[key] = record.memory
    }
    store.state.memories = { ...(store.state.memories || {}), ...memories }
    store.state.regions = {}
    store.clearFeed()
    const players = {}
    for (const record of Object.values(store.state.players)) {
      if (!record || !record.openId) continue
      record.wins = 0
      record.reveals = 0
      record.hits = 0
      record.flagToggles = 0
      record.bestByRegion = {}
      record.lastActionByRegion = {}
      record.actionHistory = []
      players[record.openId] = record
    }
    store.touch()
    return {
      ok: true,
      at,
      players,
      memories: store.state.memories,
      patch: {
        type: 'reset-all',
        at,
        players,
        memories: store.state.memories,
      },
    }
  }

  function getFeed(limit = 1000) {
    const feed = Array.isArray(store.state.feed) ? store.state.feed : []
    const max = Math.max(1, Math.min(1500, Number(limit) || 1000))
    return feed.slice(-max)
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
        operator: ownerInfo(key),
        conqueror: conquerorOf(record),
        center: Array.isArray(record.center) ? record.center : null,
        lastSweptAt: Number(record.lastSweptAt) || 0,
      }
    }
    return {
      updatedAt: store.state.updatedAt,
      regions,
      player: player ? publicPlayer(player) : null,
    }
  }

  async function enterRegion({ player, isoA2, regionId, clientId }) {
    if (!player || !player.openId) return fail(401, 'login-required')
    const regionData = await regionLoader.getRegion(isoA2, regionId)
    if (!regionData) return fail(404, 'unknown-region')
    const key = keyOf(isoA2, regionId)
    const claim = presence
      ? presence.enter({ openId: player.openId, clientId, isoA2, regionId })
      : { role: 'operator' }
    const { record, game } = loadGame(key, regionData, isoA2, regionId)
    return {
      ok: true,
      role: claim.role,
      operator: ownerInfo(key),
      snapshot: displaySnapshot(record, game, regionData, isoA2, regionId, now()),
      player: publicPlayer(store.ensurePlayer(player)),
    }
  }

  function listOnline(viewer) {
    if (!presence) return { total: 0, online: [] }
    const online = presence.online().map((entry) => {
      const record = store.state.players[entry.openId]
      return {
        openId: entry.openId,
        name: record ? record.name : '玩家',
        avatarUrl: record ? record.avatarUrl || '' : '',
        isGuest: entry.openId === 'guest',
        isAdmin: record ? isAdmin(record) : false,
        isMe: Boolean(viewer && viewer.openId === entry.openId),
        score: record ? scoreOf(record) : 0,
        rank: record ? rankOf(entry.openId) : null,
        region: entry.region ? { ...entry.region, role: entry.role } : null,
      }
    })
    online.sort((a, b) => Number(b.isMe) - Number(a.isMe) || b.score - a.score)
    return { total: online.length, online }
  }

  function getProfile({ viewer, openId }) {
    const target = store.state.players[openId]
    if (!target) return fail(404, 'unknown-player')
    const isMe = Boolean(viewer && viewer.openId === openId)
    const base = {
      openId: target.openId,
      name: target.name,
      avatarUrl: target.avatarUrl || '',
      isAdmin: isAdmin(target),
      rank: rankOf(openId),
      score: scoreOf(target),
      isMe,
    }
    if (!isMe && target.publicProfile === false) {
      return { ok: true, profile: { ...base, publicProfile: false, limited: true } }
    }

    const regions = []
    for (const [key, record] of Object.entries(store.state.regions)) {
      if (!record || !record.operators) continue
      let contributions = 0
      for (const entry of Object.values(record.operators)) {
        if (entry && entry.playerId === openId) contributions += 1
      }
      const lastAt = Number((target.lastActionByRegion || {})[key]) || 0
      if (contributions === 0 && lastAt === 0) continue
      const landCells = Number(record.landCells) || 0
      const revealedCount = Number(record.revealedCount) || 0
      regions.push({
        isoA2: record.isoA2,
        regionId: record.regionId,
        contributions,
        status: record.status,
        landCells,
        revealedCount,
        revealedPct: landCells > 0 ? Math.min(100, Math.round((revealedCount / landCells) * 100)) : 0,
        lastAt,
      })
    }
    regions.sort((a, b) => b.lastAt - a.lastAt)

    return {
      ok: true,
      profile: {
        ...base,
        email: isMe ? target.email || '' : '',
        publicProfile: target.publicProfile !== false,
        limited: false,
        wins: target.wins || 0,
        reveals: target.reveals || 0,
        hits: target.hits || 0,
        regions,
      },
    }
  }

  function updateSettings({ player, publicProfile }) {
    if (!player || !player.openId) return fail(401, 'login-required')
    if (typeof publicProfile !== 'boolean') return fail(400, 'invalid-settings')
    const record = store.ensurePlayer(player)
    record.publicProfile = publicProfile
    store.touch()
    return {
      ok: true,
      player: publicPlayer(record),
      patch: { type: 'players', players: { [record.openId]: record } },
    }
  }

  // Nickname and avatar are the only editable identity fields. The avatar is a
  // small data URL produced by the browser (already cropped and compressed), so
  // no upload directory or multipart parsing is needed.
  function updateProfile({ player, name, avatarUrl }) {
    if (!player || !player.openId) return fail(401, 'login-required')
    if (name === undefined && avatarUrl === undefined) return fail(400, 'invalid-profile')

    let nextName = null
    if (name !== undefined) {
      if (typeof name !== 'string') return fail(400, 'invalid-name')
      const trimmed = name.trim()
      if (!trimmed || trimmed.length > NAME_MAX_LENGTH) return fail(400, 'invalid-name')
      nextName = trimmed
    }

    let nextAvatar = null
    if (avatarUrl !== undefined) {
      if (typeof avatarUrl !== 'string') return fail(400, 'invalid-avatar')
      if (avatarUrl !== '' && (!AVATAR_DATA_URL.test(avatarUrl) || avatarUrl.length > AVATAR_MAX_LENGTH)) {
        return fail(400, 'invalid-avatar')
      }
      nextAvatar = avatarUrl
    }

    const record = store.ensurePlayer(player)
    if (nextName !== null) {
      record.name = nextName
      if (record.email) store.updateUser(record.email, { name: nextName })
    }
    if (nextAvatar !== null) record.avatarUrl = nextAvatar
    store.touch()
    return {
      ok: true,
      player: publicPlayer(record),
      patch: { type: 'players', players: { [record.openId]: record } },
    }
  }

  function getLeaderboard(viewer) {
    const onlineSet = new Set(presence ? presence.online().map((entry) => entry.openId) : [])
    const list = Object.values(store.state.players)
      .filter((record) => record && record.openId && record.openId !== GUEST_OPEN_ID)
      .sort(comparePlayers)
      .map((record, index) => ({
        rank: index + 1,
        openId: record.openId,
        name: record.name,
        avatarUrl: record.avatarUrl || '',
        reveals: Number(record.reveals) || 0,
        hits: Number(record.hits) || 0,
        score: scoreOf(record),
        online: onlineSet.has(record.openId),
        isMe: Boolean(viewer && viewer.openId === record.openId),
      }))
    return {
      updatedAt: store.state.updatedAt,
      total: list.length,
      list,
    }
  }

  // "Leaving a mark" is allowed only for a finished region and only for players
  // who actually swept cells there. The anchor is either one of the player's own
  // revealed cells, or the land cell nearest to a supplied coordinate.
  async function saveMemory({
    player,
    isoA2,
    regionId,
    title,
    body,
    badge,
    cellIndex,
    lng,
    lat,
  }) {
    if (!player || !player.openId) return fail(401, 'login-required')
    const regionData = await regionLoader.getRegion(isoA2, regionId)
    if (!regionData) return fail(404, 'unknown-region')
    const key = keyOf(isoA2, regionId)
    const record = store.state.regions[key]
    if (!record || record.status !== GAME_STATUS.WON) return fail(409, 'region-not-finished')

    const owner = presence ? presence.operatorOf(key) : null
    if (owner && owner.openId !== player.openId) return fail(403, 'not-operator')
    if (countContributed(record, player.openId) === 0) return fail(403, 'not-participant')

    const titleValue = readMemoryText(title, MEMORY_TITLE_MAX, { required: true })
    const bodyValue = readMemoryText(body, MEMORY_BODY_MAX)
    const badgeValue = readMemoryText(badge, MEMORY_BADGE_MAX)
    if (!titleValue.ok || !bodyValue.ok || !badgeValue.ok) return fail(400, 'invalid-memory')

    const rows = regionData.grid.rows
    const cols = regionData.grid.cols
    let anchor = null

    if (Number.isInteger(cellIndex)) {
      const row = Math.floor(cellIndex / cols)
      const col = cellIndex % cols
      if (cellIndex < 0 || cellIndex >= rows * cols) return fail(400, 'invalid-memory-cell')
      if (regionData.mask[cellIndex] !== 1) return fail(400, 'invalid-memory-cell')
      const operator = record.operators[cellIndex]
      if (
        !operator ||
        operator.playerId !== player.openId ||
        !REVEAL_ACTIONS.has(operator.action)
      ) {
        return fail(403, 'not-your-cell')
      }
      anchor = { row, col, cellIndex }
    } else if (Number.isFinite(lng) && Number.isFinite(lat)) {
      const projected = projectToCell(regionData.grid, isoA2, lng, lat)
      if (!projected) return fail(400, 'invalid-memory-cell')
      const taken = new Set(
        landmarkCells(isoA2, regionId, regionData).map((landmark) => landmark.cellIndex),
      )
      const snapped = snapToLand({
        mask: regionData.mask,
        rows,
        cols,
        row: Math.min(rows - 1, Math.max(0, projected.row)),
        col: Math.min(cols - 1, Math.max(0, projected.col)),
        taken,
      })
      if (!snapped) return fail(400, 'invalid-memory-cell')
      anchor = { row: snapped.row, col: snapped.col, cellIndex: snapped.index }
    } else {
      return fail(400, 'invalid-memory-cell')
    }

    const playerRecord = store.ensurePlayer(player)
    record.memory = {
      openId: player.openId,
      name: playerRecord.name,
      avatarUrl: playerRecord.avatarUrl || '',
      title: titleValue.text,
      body: bodyValue.text,
      badge: badgeValue.text,
      cellIndex: anchor.cellIndex,
      row: anchor.row,
      col: anchor.col,
      at: now(),
    }
    store.rememberMemory(key, record.memory)
    record.updatedAt = record.updatedAt || now()
    store.touch()
    return {
      ok: true,
      memory: record.memory,
      patch: {
        type: 'region',
        key,
        isoA2,
        regionId,
        region: record,
        players: { [player.openId]: playerRecord },
        summary: { memory: record.memory, updatedAt: record.updatedAt },
      },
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
      hits: playerRecord.hits || 0,
      flagToggles: playerRecord.flagToggles || 0,
      score: scoreOf(playerRecord),
      rank: rankOf(playerRecord.openId),
      publicProfile: playerRecord.publicProfile !== false,
      bestByRegion: playerRecord.bestByRegion || {},
    }
  }

  return {
    getWorld,
    getGame,
    applyAction,
    resetRegion,
    resetAll,
    getFeed,
    enterRegion,
    listOnline,
    getProfile,
    updateSettings,
    updateProfile,
    getLeaderboard,
    saveMemory,
    isAdmin,
    publicPlayer,
  }
}

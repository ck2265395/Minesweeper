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
const NAME_MAX_LENGTH = 24
const AVATAR_DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/
const AVATAR_MAX_LENGTH = 200 * 1024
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
    return Math.max(0, wins * 50 + reveals - hits * 5)
  }

  function rankOf(openId) {
    const ranked = Object.values(store.state.players).sort((a, b) => scoreOf(b) - scoreOf(a))
    const index = ranked.findIndex((item) => item.openId === openId)
    return index < 0 ? null : index + 1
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
      operator: ownerInfo(keyOf(isoA2, regionId)),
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
    if (outcome.hitMine) playerRecord.hits = (playerRecord.hits || 0) + 1
    if (action === 'flag') playerRecord.flagToggles = (playerRecord.flagToggles || 0) + 1
    playerRecord.lastActionByRegion = playerRecord.lastActionByRegion || {}
    playerRecord.lastActionByRegion[key] = at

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
        operator: ownerInfo(key),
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
    return { ok: true, player: publicPlayer(record) }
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
    return { ok: true, player: publicPlayer(record) }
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
    enterRegion,
    listOnline,
    getProfile,
    updateSettings,
    updateProfile,
    isAdmin,
    publicPlayer,
  }
}

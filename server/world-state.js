// Versioned world state persisted to a standalone JSON file. The file owns the
// shared world (players, region games, per-cell operators, revoked sessions and
// recently applied action ids). Saves are atomic and lightly debounced.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const WORLD_STATE_VERSION = 2
export const ACTION_HISTORY_LIMIT = 60
const ACTION_RETENTION_MS = 24 * 60 * 60 * 1000

function trimHistory(list) {
  if (!Array.isArray(list)) return []
  return list
    .filter((entry) => entry && typeof entry === 'object' && typeof entry.actionId === 'string')
    .slice(-ACTION_HISTORY_LIMIT)
}

function emptyState() {
  return {
    version: WORLD_STATE_VERSION,
    updatedAt: Date.now(),
    players: {},
    users: {},
    regions: {},
    sessions: {},
    actions: {},
  }
}

function migrateState(value) {
  value.users = value.users || {}
  for (const player of Object.values(value.players || {})) {
    if (!player || typeof player !== 'object') continue
    player.actionHistory = trimHistory(player.actionHistory)
    player.bestByRegion = player.bestByRegion || {}
    player.lastActionByRegion = player.lastActionByRegion || {}
    if (typeof player.publicProfile !== 'boolean') player.publicProfile = true
  }
  for (const record of Object.values(value.regions || {})) {
    if (!record || typeof record !== 'object') continue
    record.operators = record.operators || {}
    if (!('conqueror' in record)) record.conqueror = null
    if (!('memory' in record)) record.memory = null
    if (!Number.isFinite(record.lastSweptAt)) record.lastSweptAt = 0
  }
  value.version = WORLD_STATE_VERSION
  return value
}

function normalizePlayer(profile, at) {
  return {
    openId: profile.openId,
    unionId: profile.unionId || '',
    email: profile.email || '',
    name: profile.name || '玩家',
    avatarUrl: profile.avatarUrl || '',
    createdAt: at,
    lastLoginAt: at,
    wins: 0,
    reveals: 0,
    hits: 0,
    flagToggles: 0,
    bestByRegion: {},
    lastActionByRegion: {},
    actionHistory: [],
    publicProfile: true,
  }
}

export function createStateStore({ filePath, saveDelayMs = 250, now = () => Date.now(), logger = console }) {
  let state = emptyState()
  let loaded = false
  let timer = null
  let writeChain = Promise.resolve()

  function prune() {
    const current = now()
    for (const [sid, entry] of Object.entries(state.sessions)) {
      if (!entry || !Number.isFinite(entry.exp) || entry.exp <= current) delete state.sessions[sid]
    }
    for (const [actionId, at] of Object.entries(state.actions)) {
      if (!Number.isFinite(at) || current - at > ACTION_RETENTION_MS) delete state.actions[actionId]
    }
    for (const player of Object.values(state.players || {})) {
      if (player && Array.isArray(player.actionHistory) && player.actionHistory.length > ACTION_HISTORY_LIMIT) {
        player.actionHistory = player.actionHistory.slice(-ACTION_HISTORY_LIMIT)
      }
    }
  }

  function isUsable(value) {
    return (
      value &&
      typeof value === 'object' &&
      (value.version === 1 || value.version === WORLD_STATE_VERSION) &&
      value.players &&
      value.regions &&
      value.sessions &&
      value.actions
    )
  }

  async function backupCorrupt(reason) {
    if (!filePath) return
    const backup = `${filePath}.corrupt-${Date.now()}`
    try {
      await rename(filePath, backup)
      logger.warn(`[world-state] ${reason}; moved to ${backup}`)
    } catch (error) {
      logger.warn(`[world-state] ${reason}; could not move corrupt file`)
    }
  }

  async function load() {
    if (loaded) return state
    loaded = true
    if (!filePath) return state
    try {
      const raw = await readFile(filePath, 'utf8')
      const parsed = JSON.parse(raw)
      if (!isUsable(parsed)) {
        await backupCorrupt('unsupported state version')
        state = emptyState()
        return state
      }
      state = migrateState(parsed)
      // Files created before email accounts existed simply gain an empty map.
      state.users = state.users || {}
      prune()
      return state
    } catch (error) {
      if (error.code !== 'ENOENT') {
        await backupCorrupt('state file is not valid JSON')
      }
      state = emptyState()
      return state
    }
  }

  async function writeSnapshot() {
    if (!filePath) return
    await mkdir(path.dirname(filePath), { recursive: true })
    prune()
    state.updatedAt = now()
    const temporary = `${filePath}.tmp-${process.pid}`
    await writeFile(temporary, `${JSON.stringify(state)}\n`, 'utf8')
    await rename(temporary, filePath)
  }

  function scheduleSave() {
    if (!filePath) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      writeChain = writeChain
        .then(() => writeSnapshot())
        .catch((error) => logger.error('[world-state] save failed', error))
    }, saveDelayMs)
    if (typeof timer.unref === 'function') timer.unref()
  }

  async function saveNow() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    writeChain = writeChain
      .then(() => writeSnapshot())
      .catch((error) => logger.error('[world-state] save failed', error))
    await writeChain
  }

  async function flush() {
    await saveNow()
  }

  function touch() {
    state.updatedAt = now()
    scheduleSave()
  }

  function upsertPlayer(profile, { countLogin = true } = {}) {
    const at = now()
    const existing = state.players[profile.openId]
    if (!existing) {
      const created = normalizePlayer(profile, at)
      state.players[profile.openId] = created
      touch()
      return created
    }
    if (profile.unionId) existing.unionId = profile.unionId
    if (profile.email) existing.email = profile.email
    if (profile.name) existing.name = profile.name
    if (profile.avatarUrl) existing.avatarUrl = profile.avatarUrl
    if (countLogin) existing.lastLoginAt = at
    existing.bestByRegion = existing.bestByRegion || {}
    existing.lastActionByRegion = existing.lastActionByRegion || {}
    existing.actionHistory = trimHistory(existing.actionHistory)
    if (!Number.isFinite(existing.wins)) existing.wins = 0
    if (!Number.isFinite(existing.reveals)) existing.reveals = 0
    if (!Number.isFinite(existing.hits)) existing.hits = 0
    if (!Number.isFinite(existing.flagToggles)) existing.flagToggles = 0
    if (typeof existing.publicProfile !== 'boolean') existing.publicProfile = true
    touch()
    return existing
  }

  // A signed session can outlive the state file; recreate a minimal player so
  // the identity still works while keeping any statistics that are still here.
  function ensurePlayer(profile) {
    const existing = state.players[profile.openId]
    if (existing) return existing
    return upsertPlayer(profile)
  }

  function revokeSession(sid, exp) {
    if (!sid) return
    state.sessions[sid] = { revokedAt: now(), exp: Number(exp) || now() }
    touch()
  }

  function isSessionRevoked(sid) {
    return Boolean(sid && state.sessions[sid])
  }

  function findUser(email) {
    return state.users[email] || null
  }

  function saveUser(user) {
    state.users[user.email] = user
    touch()
    return user
  }

  // Editing the display name must also update the account record; otherwise the
  // next sign-in would restore the registration-time name from users[email].
  function updateUser(email, patch) {
    const user = state.users[email]
    if (!user) return null
    if (patch && typeof patch.name === 'string') user.name = patch.name
    touch()
    return user
  }

  function hasAction(actionId) {
    return Boolean(actionId && state.actions[actionId] !== undefined)
  }

  function rememberAction(actionId) {
    state.actions[actionId] = now()
  }

  return {
    load,
    flush,
    saveNow,
    touch,
    upsertPlayer,
    ensurePlayer,
    findUser,
    saveUser,
    updateUser,
    revokeSession,
    isSessionRevoked,
    hasAction,
    rememberAction,
    get state() {
      return state
    },
  }
}

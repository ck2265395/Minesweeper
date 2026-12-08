// Shared-world bridge. The local JSON file always remains a usable store; when
// REDIS_URL is configured Redis becomes authoritative.
//
// Commit protocol (single writer from this instance at a time):
//   beginWrite(): acquire a short Redis lock, pull any newer remote events
//   mutate the world through game-service
//   commit(): atomically INCR the global sequence, append the delta event,
//             compact a snapshot every `snapshotEvery` commits, release lock.
// Other instances poll the event list every `pollMs`, apply the deltas to their
// in-memory world and forward them to their own SSE clients.

import { createRedisClient } from './redis-client.js'

const LOCK_TTL_MS = 5000
const LOCK_WAIT_MS = 2500
const LOCK_RETRY_MS = 60

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function regionKeyOf(isoA2, regionId) {
  return `${isoA2}:${regionId}`
}

export function createSharedWorld({
  store,
  redisUrl = '',
  prefix = 'minesweeper:teaching:',
  instanceId = 'local',
  snapshotEvery = 250,
  eventRetention = 600,
  pollMs = 800,
  now = () => Date.now(),
  logger = console,
  onRemoteEvent = null,
} = {}) {
  const enabled = Boolean(redisUrl)
  const client = enabled ? createRedisClient({ url: redisUrl, logger }) : null
  const keys = {
    seq: `${prefix}seq`,
    events: `${prefix}events`,
    snapshot: `${prefix}snapshot`,
    lock: `${prefix}lock`,
  }
  let lastSeq = 0
  let commits = 0
  let pollTimer = null
  let started = false

  function applyEvent(event) {
    if (!event || typeof event !== 'object') return false
    const state = store.state
    if (event.type === 'reset-all') {
      state.regions = {}
      state.feed = []
      state.players = event.players || state.players
      state.memories = event.memories || state.memories
      state.seq = Number(event.seq) || state.seq
      store.touch()
      return true
    }
    if (event.regionKey) {
      if (event.region === null) delete state.regions[event.regionKey]
      else state.regions[event.regionKey] = event.region
    }
    if (event.players && typeof event.players === 'object') {
      for (const [openId, player] of Object.entries(event.players)) {
        if (player) state.players[openId] = player
      }
    }
    if (event.memories && typeof event.memories === 'object') {
      state.memories = state.memories || {}
      Object.assign(state.memories, event.memories)
    }
    if (Array.isArray(event.feed)) {
      for (const item of event.feed) store.appendFeed(item)
    }
    state.seq = Math.max(Number(event.seq) || 0, state.seq || 0)
    store.setSeq(state.seq)
    store.touch()
    return true
  }

  async function readRemoteSeq() {
    const raw = await client.send('GET', keys.seq)
    return Number(raw) || 0
  }

  async function loadSnapshot() {
    const raw = await client.send('GET', keys.snapshot)
    if (!raw) return false
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || !parsed.state) return false
      store.replaceState(parsed.state)
      lastSeq = Number(parsed.seq) || Number(parsed.state.seq) || 0
      store.setSeq(lastSeq)
      return true
    } catch (error) {
      logger.warn(`[shared] snapshot is not valid JSON: ${error.message}`)
      return false
    }
  }

  // Reads the event chain and applies everything newer than lastSeq. A gap
  // (events trimmed before we caught up) falls back to the latest snapshot.
  async function pull() {
    if (!enabled) return false
    const remoteSeq = await readRemoteSeq()
    if (remoteSeq <= lastSeq) return false
    if (!lastSeq || remoteSeq - lastSeq > eventRetention) {
      const restored = await loadSnapshot()
      if (!restored) {
        // No usable snapshot: adopt the remote sequence and reload events from
        // the beginning of the retained window.
        lastSeq = 0
      } else if (lastSeq >= remoteSeq) {
        return true
      }
    }
    const raw = await client.send('LRANGE', keys.events, 0, -1)
    const items = Array.isArray(raw) ? raw : []
    let applied = false
    for (const item of items) {
      let event = null
      try {
        event = JSON.parse(item)
      } catch (error) {
        continue
      }
      if (!event || !Number.isFinite(event.seq) || event.seq <= lastSeq) continue
      if (event.seq > lastSeq + 1 && lastSeq > 0) {
        const restored = await loadSnapshot()
        if (restored) return true
      }
      applyEvent(event)
      lastSeq = event.seq
      applied = true
      if (typeof onRemoteEvent === 'function') onRemoteEvent(event)
    }
    return applied
  }

  async function acquireLock() {
    const token = `${instanceId}:${process.pid}:${Math.random().toString(36).slice(2)}`
    const deadline = Date.now() + LOCK_WAIT_MS
    while (Date.now() < deadline) {
      const result = await client.send('SET', keys.lock, token, 'NX', 'PX', LOCK_TTL_MS)
      if (result === 'OK') return token
      await sleep(LOCK_RETRY_MS)
    }
    return null
  }

  async function releaseLock(token) {
    if (!token) return
    const current = await client.send('GET', keys.lock)
    if (current === token) await client.send('DEL', keys.lock)
  }

  async function saveSnapshot(seq) {
    const payload = JSON.stringify({ seq, at: now(), state: store.state })
    await client.send('SET', keys.snapshot, payload)
  }

  async function bootstrap() {
    if (!enabled) return
    await client.connect()
    await client.send('SET', keys.seq, 0, 'NX')
    const restored = await loadSnapshot()
    if (restored) {
      // Remote snapshot wins over a stale local file. Any events committed
      // after that snapshot are replayed by pull().
      store.setSeq(lastSeq)
      await pull()
      return
    }
    // First instance seeds Redis from whatever the local file already has.
    const seq = Math.max(0, Number(store.state.seq) || 0)
    await client.send('SET', keys.seq, seq)
    lastSeq = seq
    await saveSnapshot(seq)
  }

  // Called before mutating the world. Returns a lock token or null when the
  // shared store is busy; when a newer remote state was pulled the caller must
  // rebuild its response from the refreshed world.
  async function beginWrite() {
    if (!enabled) {
      lastSeq = Number(store.state.seq) || 0
      return { ok: true, token: null, pulled: false }
    }
    const token = await acquireLock()
    if (!token) return { ok: false, status: 503, reason: 'world-busy' }
    try {
      const pulled = await pull()
      return { ok: true, token, pulled }
    } catch (error) {
      await releaseLock(token)
      logger.error('[shared] beginWrite failed', error)
      return { ok: false, status: 503, reason: 'world-unavailable' }
    }
  }

  // Persists the delta for this commit. `event` must already describe the patch
  // produced by the game service (region, players, feed). Returns the event
  // including the global sequence number that SSE clients merge by.
  async function commit(token, event) {
    const state = store.state
    if (!enabled) {
      state.seq = (Number(state.seq) || 0) + 1
      lastSeq = state.seq
      const localEvent = { ...event, seq: state.seq, at: event.at || now() }
      store.touch()
      return localEvent
    }
    try {
      // The lock should have kept the world still; verify the version before
      // reserving a sequence so a stale lock cannot burn a global number.
      const remoteSeq = await readRemoteSeq()
      if (remoteSeq !== lastSeq) {
        await pull()
        await releaseLock(token)
        return { conflict: true, seq: remoteSeq }
      }
      const seq = Number(await client.send('INCR', keys.seq)) || lastSeq + 1
      if (seq !== lastSeq + 1) {
        // Someone else committed while we were mutating; our patch is stale.
        await pull()
        await releaseLock(token)
        return { conflict: true, seq }
      }
      const sharedEvent = { ...event, seq, at: event.at || now(), instanceId }
      await client.send('RPUSH', keys.events, JSON.stringify(sharedEvent))
      await client.send('LTRIM', keys.events, -eventRetention, -1)
      lastSeq = seq
      store.setSeq(seq)
      store.touch()
      commits += 1
      if (commits % snapshotEvery === 0) await saveSnapshot(seq)
      await releaseLock(token)
      return sharedEvent
    } catch (error) {
      await releaseLock(token)
      logger.error('[shared] commit failed', error)
      throw error
    }
  }

  async function abort(token) {
    if (!enabled || !token) return
    try {
      await releaseLock(token)
    } catch (error) {
      logger.warn(`[shared] release failed: ${error.message}`)
    }
  }

  function start() {
    if (!enabled || started) return
    started = true
    const loop = async () => {
      try {
        await pull()
      } catch (error) {
        logger.warn(`[shared] poll failed: ${error.message}`)
      }
      pollTimer = setTimeout(loop, pollMs)
      if (typeof pollTimer.unref === 'function') pollTimer.unref()
    }
    loop()
  }

  function stop() {
    if (pollTimer) clearTimeout(pollTimer)
    pollTimer = null
    if (client) client.close()
  }

  return {
    enabled,
    bootstrap,
    beginWrite,
    commit,
    abort,
    pull,
    start,
    stop,
    regionKeyOf,
    get seq() {
      return lastSeq
    },
  }
}

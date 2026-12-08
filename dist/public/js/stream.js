// DOM-free realtime helpers.
//
// createDeltaMerger() enforces the world-version contract: deltas older than
// the current version are duplicates, gaps ask the caller to realign, and feed
// items are deduplicated by id. createEventStream() wraps EventSource with a
// heartbeat watchdog and reconnect notification; neither function touches the
// document, so both can be exercised by node:test.

export function mergeFeed(list, incoming, limit = 1000) {
  const byId = new Map()
  for (const item of list || []) {
    if (item && typeof item.id === 'string') byId.set(item.id, item)
  }
  for (const item of incoming || []) {
    if (!item || typeof item.id !== 'string') continue
    if (!byId.has(item.id)) byId.set(item.id, item)
  }
  const merged = [...byId.values()].sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0))
  return merged.slice(-Math.max(1, limit))
}

export function createDeltaMerger({ version = 0, feed = [], feedLimit = 1000 } = {}) {
  let worldVersion = Number(version) || 0
  let items = mergeFeed(feed, [], feedLimit)
  const seenActions = new Set()
  let resyncCount = 0

  function reset(nextVersion) {
    worldVersion = Number(nextVersion) || 0
    seenActions.clear()
    resyncCount += 1
  }

  function accept(delta) {
    if (!delta || typeof delta !== 'object') return { action: 'ignore', version: worldVersion }
    const seq = Number(delta.seq) || 0
    if (seq > 0) {
      if (seq <= worldVersion) return { action: 'duplicate', version: worldVersion }
      if (worldVersion > 0 && seq > worldVersion + 1) {
        return { action: 'resync', version: worldVersion, expected: worldVersion + 1, got: seq }
      }
      worldVersion = seq
    }
    if (typeof delta.actionId === 'string') {
      if (seenActions.has(delta.actionId)) return { action: 'duplicate', version: worldVersion }
      seenActions.add(delta.actionId)
      if (seenActions.size > 4000) {
        const oldest = seenActions.values().next().value
        seenActions.delete(oldest)
      }
    }
    if (delta.type === 'reset-all') {
      items = []
      seenActions.clear()
    }
    if (Array.isArray(delta.feed)) items = mergeFeed(items, delta.feed, feedLimit)
    return { action: 'apply', version: worldVersion }
  }

  function applySnapshot(snapshot) {
    worldVersion = Number(snapshot && snapshot.version) || worldVersion
    items = mergeFeed(snapshot && snapshot.feed, [], feedLimit)
    return worldVersion
  }

  return {
    accept,
    reset,
    applySnapshot,
    get version() {
      return worldVersion
    },
    get feed() {
      return items
    },
    get resyncCount() {
      return resyncCount
    },
  }
}

export function createEventStream({
  url = '/api/events',
  handlers = {},
  EventSourceImpl = globalThis.EventSource,
  heartbeatTimeoutMs = 45000,
  retryMs = 3000,
  now = () => Date.now(),
} = {}) {
  let source = null
  let status = 'idle'
  let lastEventAt = 0
  let watchdog = null
  let retryTimer = null
  let started = false

  function setStatus(next) {
    if (status === next) return
    status = next
    if (typeof handlers.onStatus === 'function') handlers.onStatus(next)
  }

  function touch() {
    lastEventAt = now()
  }

  function armWatchdog() {
    if (watchdog) clearInterval(watchdog)
    watchdog = setInterval(() => {
      if (status !== 'open') return
      if (now() - lastEventAt <= heartbeatTimeoutMs) return
      // The connection looks half-open; force a clean reconnect.
      close()
      scheduleRetry(true)
    }, Math.max(1000, Math.floor(heartbeatTimeoutMs / 3)))
    if (typeof watchdog.unref === 'function') watchdog.unref()
  }

  function dispatch(eventName, payload) {
    touch()
    if (typeof handlers.onEvent === 'function') handlers.onEvent(eventName, payload)
    const handler = handlers[eventName]
    if (typeof handler === 'function') handler(payload)
  }

  function connect() {
    if (!EventSourceImpl) {
      setStatus('unsupported')
      return
    }
    setStatus('connecting')
    source = new EventSourceImpl(url, { withCredentials: true })
    source.onopen = () => {
      setStatus('open')
      touch()
      if (typeof handlers.onOpen === 'function') handlers.onOpen()
    }
    source.onerror = () => {
      setStatus('reconnecting')
      if (typeof handlers.onError === 'function') handlers.onError()
    }
    source.addEventListener('snapshot', (event) => {
      dispatch('snapshot', safeParse(event.data))
    })
    source.addEventListener('delta', (event) => {
      dispatch('delta', safeParse(event.data))
    })
    source.addEventListener('presence', (event) => {
      dispatch('presence', safeParse(event.data))
    })
    source.addEventListener('heartbeat', () => {
      dispatch('heartbeat', { at: now() })
    })
    armWatchdog()
  }

  function close() {
    if (source) {
      try {
        source.close()
      } catch (error) {
        // already closed
      }
      source = null
    }
    if (watchdog) clearInterval(watchdog)
    watchdog = null
  }

  function scheduleRetry(force = false) {
    if (!started || retryTimer) return
    if (!force && status === 'open') return
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!started) return
      close()
      connect()
    }, retryMs)
  }

  function start() {
    if (started) return
    started = true
    connect()
  }

  function stop() {
    started = false
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = null
    close()
    setStatus('closed')
  }

  return {
    start,
    stop,
    close,
    get status() {
      return status
    },
    get lastEventAt() {
      return lastEventAt
    },
  }
}

function safeParse(text) {
  try {
    return JSON.parse(text)
  } catch (error) {
    return null
  }
}

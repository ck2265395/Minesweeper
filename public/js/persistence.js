// Versioned localStorage envelope with throttled writes.
// Corrupt or legacy payloads are dropped without throwing; the caller falls
// back to its default state so the page never crashes on bad storage.

const ENVELOPE_VERSION = 1
const KEY_PREFIX = 'minesweeper-world:v2:'
const WRITE_DELAY_MS = 350

const pending = new Map()
let timer = 0
let listening = false

function getStorage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch (error) {
    return null
  }
}

function keyName(name) {
  return `${KEY_PREFIX}${name}`
}

function writeNow(name, data) {
  const storage = getStorage()
  if (!storage) return false
  try {
    storage.setItem(
      keyName(name),
      JSON.stringify({ version: ENVELOPE_VERSION, savedAt: Date.now(), data }),
    )
    return true
  } catch (error) {
    return false
  }
}

function flushPending() {
  if (timer) {
    clearTimeout(timer)
    timer = 0
  }
  for (const [name, data] of pending) writeNow(name, data)
  pending.clear()
}

function scheduleFlush() {
  if (timer) clearTimeout(timer)
  timer = setTimeout(flushPending, WRITE_DELAY_MS)
}

function listenForHide() {
  if (listening || typeof window === 'undefined') return
  listening = true
  window.addEventListener('pagehide', flushPending)
  window.addEventListener('beforeunload', flushPending)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPending()
  })
}

function unwrap(raw) {
  if (!raw) return { status: 'empty' }
  let parsed = null
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return { status: 'corrupt' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { status: 'corrupt' }
  }
  if (parsed.version !== ENVELOPE_VERSION || !('data' in parsed)) {
    return { status: 'legacy', value: parsed }
  }
  return { status: 'ok', value: parsed.data }
}

// options.legacyKey points at the pre-versioned key; options.migrate receives
// the raw legacy string and returns the new-format value (or null to discard).
export function readData(name, options = {}) {
  const storage = getStorage()
  if (!storage) return null
  try {
    const current = unwrap(storage.getItem(keyName(name)))
    if (current.status === 'ok') return current.value
    if (current.status === 'corrupt') {
      storage.removeItem(keyName(name))
      console.warn(`[storage] 已丢弃损坏的数据：${name}`)
    }
    if (!options.legacyKey) return null
    const rawLegacy = storage.getItem(options.legacyKey)
    if (rawLegacy === null) return null
    const migrated = options.migrate ? options.migrate(rawLegacy) : null
    if (migrated === null || migrated === undefined) {
      storage.removeItem(options.legacyKey)
      return null
    }
    writeNow(name, migrated)
    storage.removeItem(options.legacyKey)
    return migrated
  } catch (error) {
    return null
  }
}

export function writeData(name, data, options = {}) {
  if (options.immediate) {
    pending.delete(name)
    return writeNow(name, data)
  }
  listenForHide()
  pending.set(name, data)
  scheduleFlush()
  return true
}

export function removeData(name) {
  pending.delete(name)
  const storage = getStorage()
  if (!storage) return
  try {
    storage.removeItem(keyName(name))
  } catch (error) {
    // Ignore storage cleanup failures.
  }
}

export function flushStorage() {
  flushPending()
}

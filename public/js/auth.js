// Feishu identity for the browser. The session itself is an HttpOnly signed
// cookie, so this module only mirrors the public user profile and keeps tabs in
// sync through BroadcastChannel.

const CHANNEL_NAME = 'minesweeper-world:auth:v1'
const listeners = new Set()
let state = {
  user: null,
  config: null,
  loaded: false,
}
let channel = null

function emit() {
  for (const listener of listeners) {
    try {
      listener(getAuth())
    } catch (error) {
      // A broken listener must not break the rest of the UI.
    }
  }
}

function ensureChannel() {
  if (channel || typeof BroadcastChannel !== 'function') return
  channel = new BroadcastChannel(CHANNEL_NAME)
  channel.onmessage = (event) => {
    if (event.data && event.data.type === 'auth-changed') {
      refreshAuth().catch(() => {})
    }
  }
}

function publishChange() {
  ensureChannel()
  if (channel) channel.postMessage({ type: 'auth-changed' })
}

function sanitizeReturnTo(value) {
  const target = String(value || '')
  if (!target.startsWith('/') || target.startsWith('//')) return '/'
  return target
}

async function readJson(path, options = {}) {
  const response = await fetch(path, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...options,
  })
  let payload = null
  try {
    payload = await response.json()
  } catch (error) {
    payload = null
  }
  return { response, payload }
}

export function getAuth() {
  return {
    user: state.user,
    config: state.config,
    loaded: state.loaded,
  }
}

export function getUser() {
  return state.user
}

export function onAuthChange(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export async function refreshAuth() {
  const { response, payload } = await readJson('/api/auth/me')
  if (response.ok && payload && payload.data) {
    state = { ...state, user: payload.data.user || null, loaded: true }
  } else if (response.status === 401) {
    state = { ...state, user: null, loaded: true }
  }
  emit()
  return state.user
}

export async function initAuth() {
  ensureChannel()
  const [configResult, meResult] = await Promise.all([
    readJson('/api/config'),
    readJson('/api/auth/me'),
  ])
  const config =
    configResult.response.ok && configResult.payload && configResult.payload.data
      ? configResult.payload.data
      : null
  const user =
    meResult.response.ok && meResult.payload && meResult.payload.data
      ? meResult.payload.data.user || null
      : null
  state = { user, config, loaded: true }
  return getAuth()
}

export function startLogin(returnTo) {
  const target = sanitizeReturnTo(returnTo || `${window.location.pathname}${window.location.search}`)
  window.location.assign(`/api/auth/login?returnTo=${encodeURIComponent(target)}`)
}

export async function logout() {
  try {
    await readJson('/api/auth/logout', { method: 'POST' })
  } catch (error) {
    // Even if the network call fails, drop the local mirror so no writes start.
  }
  state = { ...state, user: null, loaded: true }
  emit()
  publishChange()
  return state.user
}

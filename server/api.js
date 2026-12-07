// JSON API: public world reads, email-code registration, password sign-in,
// guest play when auth is disabled, and authoritative game actions.

import { publicConfig } from './config.js'

const BODY_LIMIT = 16 * 1024

// Identity used while AUTH_ENABLED=false so the shared world stays playable
// without any account.
const GUEST_SESSION = Object.freeze({
  sid: null,
  openId: 'guest',
  email: '',
  name: '游客',
  avatarUrl: '',
  isGuest: true,
})

function sendJson(response, status, payload, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  })
  response.end(JSON.stringify(payload))
}

function ok(response, data, headers) {
  sendJson(response, 200, { code: 0, desc: 'ok', data }, headers)
}

function fail(response, status, reason) {
  sendJson(response, status, { code: status, desc: reason, data: null })
}

async function readJson(request) {
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > BODY_LIMIT) {
      const error = new Error('body-too-large')
      error.status = 413
      throw error
    }
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    const invalid = new Error('invalid-json')
    invalid.status = 400
    throw invalid
  }
}

export function createApiRouter({ config, session, emailAuth, store, gameService, logger = console }) {
  function currentSession(request) {
    if (!config.authEnabled) return GUEST_SESSION
    const payload = session.readSession(request.headers.cookie)
    if (!payload) return null
    if (store.isSessionRevoked(payload.sid)) return null
    return payload
  }

  function currentPlayer(request) {
    const profile = currentSession(request)
    if (!profile) return null
    return store.ensurePlayer(profile)
  }

  function sessionProfile(user) {
    return {
      openId: user.playerId,
      email: user.email,
      name: user.name,
      avatarUrl: '',
    }
  }

  function completeLogin(response, user) {
    const profile = sessionProfile(user)
    const player = store.upsertPlayer(profile)
    const issued = session.issueSession(profile)
    ok(
      response,
      { user: gameService.publicPlayer(player), sessionExpiresAt: issued.expiresAt },
      { 'Set-Cookie': issued.cookie },
    )
  }

  async function handleConfig(request, response) {
    if (request.method !== 'GET') return fail(response, 405, 'method-not-allowed')
    ok(response, publicConfig(config))
  }

  function handleWorld(request, response) {
    if (request.method !== 'GET') return fail(response, 405, 'method-not-allowed')
    ok(response, gameService.getWorld(currentPlayer(request)))
  }

  async function handleGame(request, response, isoA2, regionId) {
    if (request.method !== 'GET') return fail(response, 405, 'method-not-allowed')
    const result = await gameService.getGame({
      player: currentPlayer(request),
      isoA2,
      regionId,
    })
    if (!result.ok) return fail(response, result.status || 404, result.reason || 'unknown-region')
    ok(response, { snapshot: result.snapshot, player: result.player })
  }

  function handleMe(request, response) {
    if (request.method !== 'GET') return fail(response, 405, 'method-not-allowed')
    const profile = currentSession(request)
    if (!profile) return fail(response, 401, 'login-required')
    const player = store.ensurePlayer(profile)
    ok(response, {
      user: gameService.publicPlayer(player),
      authEnabled: config.authEnabled,
      emailDevMode: config.email.devMode,
    })
  }

  async function handleCode(request, response) {
    if (request.method !== 'POST') return fail(response, 405, 'method-not-allowed')
    const body = await readJson(request)
    const result = emailAuth.requestCode(body.email)
    if (!result.ok) return fail(response, result.status, result.reason)
    ok(response, { sent: true, devCode: result.devCode || null })
  }

  async function handleRegister(request, response) {
    if (request.method !== 'POST') return fail(response, 405, 'method-not-allowed')
    const body = await readJson(request)
    const result = await emailAuth.register({
      email: body.email,
      code: body.code,
      password: body.password,
      name: body.name,
    })
    if (!result.ok) return fail(response, result.status, result.reason)
    completeLogin(response, result.user)
  }

  async function handleLogin(request, response) {
    if (request.method !== 'POST') return fail(response, 405, 'method-not-allowed')
    const body = await readJson(request)
    const result = await emailAuth.login({ email: body.email, password: body.password })
    if (!result.ok) return fail(response, result.status, result.reason)
    completeLogin(response, result.user)
  }

  function handleLogout(request, response) {
    if (request.method !== 'POST') return fail(response, 405, 'method-not-allowed')
    const payload = session.readSession(request.headers.cookie)
    if (payload && payload.sid) store.revokeSession(payload.sid, payload.exp)
    ok(response, { loggedOut: true }, { 'Set-Cookie': session.clearSessionCookie() })
  }

  async function handleAction(request, response) {
    if (request.method !== 'POST') return fail(response, 405, 'method-not-allowed')
    const player = currentPlayer(request)
    if (!player) return fail(response, 401, 'login-required')
    const body = await readJson(request)
    const result = await gameService.applyAction({
      player,
      isoA2: body.isoA2,
      regionId: body.regionId,
      action: body.action,
      row: body.row,
      col: body.col,
      actionId: body.actionId,
    })
    if (!result.ok) return fail(response, result.status || 409, result.reason || 'rejected')
    ok(response, {
      replayed: result.replayed === true,
      result: result.result,
      snapshot: result.snapshot,
      player: result.player || gameService.publicPlayer(player),
    })
  }

  async function handleReset(request, response) {
    if (request.method !== 'POST') return fail(response, 405, 'method-not-allowed')
    const player = currentPlayer(request)
    if (!player) return fail(response, 401, 'login-required')
    if (!gameService.isAdmin(player)) return fail(response, 403, 'admin-required')
    const body = await readJson(request)
    const result = await gameService.resetRegion({
      player,
      isoA2: body.isoA2,
      regionId: body.regionId,
      seed: body.seed,
    })
    if (!result.ok) return fail(response, result.status || 400, result.reason || 'reset-failed')
    ok(response, { snapshot: result.snapshot })
  }

  async function handle(request, response) {
    const url = new URL(request.url || '/', 'http://localhost')
    const pathname = url.pathname
    try {
      if (pathname === '/api/config') return await handleConfig(request, response)
      if (pathname === '/api/world') return handleWorld(request, response)
      if (pathname === '/api/auth/me') return handleMe(request, response)
      if (pathname === '/api/auth/logout') return handleLogout(request, response)
      if (pathname === '/api/auth/email/code') return await handleCode(request, response)
      if (pathname === '/api/auth/email/register') return await handleRegister(request, response)
      if (pathname === '/api/auth/email/login') return await handleLogin(request, response)
      if (pathname === '/api/actions') return await handleAction(request, response)
      if (pathname === '/api/admin/reset') return await handleReset(request, response)

      const gameMatch = /^\/api\/game\/([^/]+)\/([^/]+)$/.exec(pathname)
      if (gameMatch) {
        return await handleGame(
          request,
          response,
          decodeURIComponent(gameMatch[1]),
          decodeURIComponent(gameMatch[2]),
        )
      }

      fail(response, 404, 'not-found')
    } catch (error) {
      const status = Number.isInteger(error.status) ? error.status : 500
      if (status >= 500) logger.error(error)
      fail(response, status, status === 500 ? 'internal-error' : error.message)
    }
  }

  return { handle }
}

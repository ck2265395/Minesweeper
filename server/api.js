// JSON API: public world reads, email-code registration, password sign-in,
// guest play when auth is disabled, and authoritative game actions.

import { publicConfig } from './config.js'
import { regionKeyOf } from './presence.js'

const BODY_LIMIT = 16 * 1024
// Profile edits carry a small base64 avatar, so this route needs a larger cap.
const PROFILE_BODY_LIMIT = 220 * 1024
const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
const ISO_A2_PATTERN = /^[A-Za-z]{2}$/
const REGION_ID_PATTERN = /^[\w-]{1,64}$/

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

async function readJson(request, limit = BODY_LIMIT) {
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) {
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

function readClientId(value) {
  return typeof value === 'string' && CLIENT_ID_PATTERN.test(value) ? value : null
}

function readRegion(body) {
  if (typeof body.isoA2 !== 'string' || typeof body.regionId !== 'string') return null
  if (!ISO_A2_PATTERN.test(body.isoA2) || !REGION_ID_PATTERN.test(body.regionId)) return null
  return { isoA2: body.isoA2.toUpperCase(), regionId: body.regionId }
}

export function createApiRouter({
  config,
  session,
  emailAuth,
  store,
  gameService,
  presence = null,
  shared = null,
  realtime = null,
  logger = console,
}) {
  // Every world mutation runs through the shared write lock so cross-instance
  // commits are serialised and each one is published as a sequenced delta.
  async function beginShared() {
    if (!shared) return { ok: true, token: null }
    return shared.beginWrite()
  }

  async function publish(token, patch, extra = {}) {
    if (!patch) {
      if (shared) await shared.abort(token)
      return null
    }
    if (!shared) return null
    let event = null
    try {
      event = await shared.commit(token, { ...patch, ...extra })
    } catch (error) {
      logger.error('[api] shared commit failed', error)
      return null
    }
    if (event && event.conflict) return event
    if (event && realtime) realtime.broadcast('delta', event)
    return event
  }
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
    const begin = await beginShared()
    if (!begin.ok) return fail(response, begin.status || 503, begin.reason || 'world-busy')
    let result
    try {
      result = await gameService.applyAction({
        player,
        isoA2: body.isoA2,
        regionId: body.regionId,
        action: body.action,
        row: body.row,
        col: body.col,
        actionId: body.actionId,
      })
    } catch (error) {
      await (shared ? shared.abort(begin.token) : null)
      throw error
    }
    if (!result.ok) {
      await (shared ? shared.abort(begin.token) : null)
      return fail(response, result.status || 409, result.reason || 'rejected')
    }
    if (result.replayed) {
      await (shared ? shared.abort(begin.token) : null)
    } else {
      const event = await publish(begin.token, result.patch, { feed: result.feed || [] })
      if (event && event.conflict) return fail(response, 409, 'conflict')
    }
    ok(response, {
      replayed: result.replayed === true,
      result: result.result,
      snapshot: result.snapshot,
      player: result.player || gameService.publicPlayer(player),
    })
  }

  // Full reset is reserved for administrators. Server-side checks make the
  // button irrelevant for ordinary players.
  async function handleResetAll(request, response) {
    if (request.method !== 'POST') return fail(response, 405, 'method-not-allowed')
    const player = currentPlayer(request)
    if (!player) return fail(response, 401, 'login-required')
    if (!gameService.isAdmin(player)) return fail(response, 403, 'admin-required')
    const begin = await beginShared()
    if (!begin.ok) return fail(response, begin.status || 503, begin.reason || 'world-busy')
    let result
    try {
      result = await gameService.resetAll({ player })
    } catch (error) {
      await (shared ? shared.abort(begin.token) : null)
      throw error
    }
    if (!result.ok) {
      await (shared ? shared.abort(begin.token) : null)
      return fail(response, result.status || 400, result.reason || 'reset-failed')
    }
    const event = await publish(begin.token, result.patch)
    if (event && event.conflict) return fail(response, 409, 'conflict')
    ok(response, { reset: true, at: result.at, player: gameService.publicPlayer(player) })
  }

  async function handleReset(request, response) {
    if (request.method !== 'POST') return fail(response, 405, 'method-not-allowed')
    const player = currentPlayer(request)
    if (!player) return fail(response, 401, 'login-required')
    if (!gameService.isAdmin(player)) return fail(response, 403, 'admin-required')
    const body = await readJson(request)
    const begin = await beginShared()
    if (!begin.ok) return fail(response, begin.status || 503, begin.reason || 'world-busy')
    let result
    try {
      result = await gameService.resetRegion({
        player,
        isoA2: body.isoA2,
        regionId: body.regionId,
        seed: body.seed,
      })
    } catch (error) {
      await (shared ? shared.abort(begin.token) : null)
      throw error
    }
    if (!result.ok) {
      await (shared ? shared.abort(begin.token) : null)
      return fail(response, result.status || 400, result.reason || 'reset-failed')
    }
    const event = await publish(begin.token, result.patch)
    if (event && event.conflict) return fail(response, 409, 'conflict')
    ok(response, { snapshot: result.snapshot })
  }

  function handlePresence(request, response) {
    if (request.method !== 'GET') return fail(response, 405, 'method-not-allowed')
    ok(response, gameService.listOnline(currentPlayer(request)))
  }

  async function handleHeartbeat(request, response) {
    if (request.method !== 'POST') return fail(response, 405, 'method-not-allowed')
    const player = currentPlayer(request)
    if (!player) return fail(response, 401, 'login-required')
    if (!presence) return ok(response, { heartbeat: true })
    const body = await readJson(request)
    const clientId = readClientId(body.clientId)
    if (!clientId) return fail(response, 400, 'invalid-client-id')
    const target = readRegion(body)
    const region = target ? { ...target, key: regionKeyOf(target.isoA2, target.regionId) } : null
    presence.heartbeat({ openId: player.openId, clientId, region })
    ok(response, { heartbeat: true, online: presence.online().length })
  }

  async function handlePresenceLeave(request, response) {
    if (request.method !== 'POST') return fail(response, 405, 'method-not-allowed')
    const player = currentPlayer(request)
    if (!player) return fail(response, 401, 'login-required')
    const body = await readJson(request)
    if (presence) {
      const target = readRegion(body)
      presence.leave({
        openId: player.openId,
        clientId: readClientId(body.clientId),
        key: target ? regionKeyOf(target.isoA2, target.regionId) : null,
      })
    }
    ok(response, { left: true })
  }

  async function handleEnterRegion(request, response) {
    if (request.method !== 'POST') return fail(response, 405, 'method-not-allowed')
    const player = currentPlayer(request)
    if (!player) return fail(response, 401, 'login-required')
    const body = await readJson(request)
    const target = readRegion(body)
    if (!target) return fail(response, 400, 'invalid-region')
    const result = await gameService.enterRegion({
      player,
      isoA2: target.isoA2,
      regionId: target.regionId,
      clientId: readClientId(body.clientId),
    })
    if (!result.ok) return fail(response, result.status || 400, result.reason || 'enter-failed')
    ok(response, {
      role: result.role,
      operator: result.operator,
      snapshot: result.snapshot,
      player: result.player,
    })
  }

  async function handleLeaveRegion(request, response) {
    if (request.method !== 'POST') return fail(response, 405, 'method-not-allowed')
    const player = currentPlayer(request)
    if (!player) return fail(response, 401, 'login-required')
    const body = await readJson(request)
    if (presence) {
      const target = readRegion(body)
      presence.leave({
        openId: player.openId,
        clientId: readClientId(body.clientId),
        key: target ? regionKeyOf(target.isoA2, target.regionId) : null,
      })
    }
    ok(response, { left: true })
  }

  function handleProfile(request, response, openId) {
    if (request.method !== 'GET') return fail(response, 405, 'method-not-allowed')
    const result = gameService.getProfile({ viewer: currentPlayer(request), openId })
    if (!result.ok) return fail(response, result.status || 404, result.reason || 'unknown-player')
    ok(response, { profile: result.profile })
  }

  async function handlePrivacy(request, response) {
    if (request.method !== 'POST') return fail(response, 405, 'method-not-allowed')
    const player = currentPlayer(request)
    if (!player) return fail(response, 401, 'login-required')
    const body = await readJson(request)
    const begin = await beginShared()
    if (!begin.ok) return fail(response, begin.status || 503, begin.reason || 'world-busy')
    const result = gameService.updateSettings({ player, publicProfile: body.publicProfile })
    if (!result.ok) {
      await (shared ? shared.abort(begin.token) : null)
      return fail(response, result.status || 400, result.reason || 'update-failed')
    }
    await publish(begin.token, result.patch)
    ok(response, { player: result.player })
  }

  async function handleProfileUpdate(request, response) {
    if (request.method !== 'POST') return fail(response, 405, 'method-not-allowed')
    const player = currentPlayer(request)
    if (!player) return fail(response, 401, 'login-required')
    const body = await readJson(request, PROFILE_BODY_LIMIT)
    const begin = await beginShared()
    if (!begin.ok) return fail(response, begin.status || 503, begin.reason || 'world-busy')
    const result = gameService.updateProfile({
      player,
      name: body.name,
      avatarUrl: body.avatarUrl,
    })
    if (!result.ok) {
      await (shared ? shared.abort(begin.token) : null)
      return fail(response, result.status || 400, result.reason || 'update-failed')
    }
    await publish(begin.token, result.patch)
    ok(response, { player: result.player })
  }

  function handleLeaderboard(request, response) {
    if (request.method !== 'GET') return fail(response, 405, 'method-not-allowed')
    ok(response, gameService.getLeaderboard(currentPlayer(request)))
  }

  async function handleMemory(request, response) {
    if (request.method !== 'POST') return fail(response, 405, 'method-not-allowed')
    const player = currentPlayer(request)
    if (!player) return fail(response, 401, 'login-required')
    const body = await readJson(request)
    const begin = await beginShared()
    if (!begin.ok) return fail(response, begin.status || 503, begin.reason || 'world-busy')
    let result
    try {
      result = await gameService.saveMemory({
        player,
        isoA2: body.isoA2,
        regionId: body.regionId,
        title: body.title,
        body: body.body,
        badge: body.badge,
        cellIndex: body.cellIndex,
        lng: body.lng,
        lat: body.lat,
      })
    } catch (error) {
      await (shared ? shared.abort(begin.token) : null)
      throw error
    }
    if (!result.ok) {
      await (shared ? shared.abort(begin.token) : null)
      return fail(response, result.status || 400, result.reason || 'memory-failed')
    }
    await publish(begin.token, result.patch)
    ok(response, { memory: result.memory })
  }

  function handleFeed(request, response) {
    if (request.method !== 'GET') return fail(response, 405, 'method-not-allowed')
    const limit = Number(new URL(request.url || '/', 'http://localhost').searchParams.get('limit'))
    ok(response, { feed: gameService.getFeed(limit || 1000) })
  }

  function handleEvents(request, response) {
    if (request.method !== 'GET') return fail(response, 405, 'method-not-allowed')
    if (!realtime) {
      fail(response, 503, 'realtime-unavailable')
      return
    }
    const player = currentPlayer(request)
    realtime.attach(request, response, { openId: player ? player.openId : '' })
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
      if (pathname === '/api/events') return handleEvents(request, response)
      if (pathname === '/api/feed') return handleFeed(request, response)
      if (pathname === '/api/admin/reset') return await handleReset(request, response)
      if (pathname === '/api/admin/reset-all') return await handleResetAll(request, response)
      if (pathname === '/api/presence') return handlePresence(request, response)
      if (pathname === '/api/presence/heartbeat') return await handleHeartbeat(request, response)
      if (pathname === '/api/presence/leave') return await handlePresenceLeave(request, response)
      if (pathname === '/api/regions/enter') return await handleEnterRegion(request, response)
      if (pathname === '/api/regions/leave') return await handleLeaveRegion(request, response)
      if (pathname === '/api/settings/privacy') return await handlePrivacy(request, response)
      if (pathname === '/api/settings/profile') return await handleProfileUpdate(request, response)
      if (pathname === '/api/leaderboard') return handleLeaderboard(request, response)
      if (pathname === '/api/memory') return await handleMemory(request, response)

      const playerMatch = /^\/api\/players\/([^/]+)$/.exec(pathname)
      if (playerMatch) return handleProfile(request, response, decodeURIComponent(playerMatch[1]))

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

// HTTP API for Feishu login, the public world snapshot and authenticated
// actions. Browsing is public; every mutation requires a valid signed session.

import { publicConfig } from './config.js'
import { STATE_COOKIE } from './session.js'

const BODY_LIMIT = 16 * 1024

// Identity used while AUTH_ENABLED=false so the shared world stays playable
// without any Feishu credentials.
const GUEST_PROFILE = Object.freeze({ openId: 'guest', name: '游客', avatarUrl: '' })
const GUEST_SESSION = Object.freeze({
  sid: null,
  openId: GUEST_PROFILE.openId,
  name: GUEST_PROFILE.name,
  avatarUrl: '',
  isGuest: true,
})

function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...headers,
  })
  res.end(body)
}

function ok(res, data, headers) {
  sendJson(res, 200, { code: 0, desc: 'ok', data }, headers)
}

function fail(res, status, reason) {
  sendJson(res, status, { code: status, desc: reason, data: null })
}

function redirect(res, location, cookies = []) {
  const headers = { Location: location, 'Cache-Control': 'no-store' }
  if (cookies.length) headers['Set-Cookie'] = cookies
  res.writeHead(302, headers)
  res.end()
}

function withQuery(pathname, key, value) {
  const url = new URL(pathname, 'http://localhost')
  url.searchParams.set(key, value)
  return `${url.pathname}${url.search}`
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > BODY_LIMIT) {
        reject(Object.assign(new Error('payload-too-large'), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolve(parsed && typeof parsed === 'object' ? parsed : {})
      } catch (error) {
        reject(Object.assign(new Error('invalid-json'), { status: 400 }))
      }
    })
    req.on('error', reject)
  })
}

function sessionProfile(session) {
  return { openId: session.openId, name: session.name, avatarUrl: session.avatarUrl }
}

export function createApiRouter({ config, session, feishu, store, gameService, logger = console }) {
  function currentSession(req) {
    if (!config.authEnabled) return GUEST_SESSION
    const payload = session.readSession(req.headers.cookie)
    if (!payload) return null
    if (store.isSessionRevoked(payload.sid)) return null
    return payload
  }

  function currentPlayer(req) {
    const payload = currentSession(req)
    if (!payload) return null
    return store.ensurePlayer(sessionProfile(payload))
  }

  async function handleAuthLogin(req, res, url) {
    if (req.method !== 'GET') {
      fail(res, 405, 'method-not-allowed')
      return
    }
    const returnTo = url.searchParams.get('returnTo') || '/'
    if (!config.authEnabled) {
      redirect(res, withQuery('/', 'authError', 'login-disabled'))
      return
    }
    if (!config.feishu.configured) {
      redirect(res, withQuery('/', 'authError', 'feishu-not-configured'))
      return
    }
    const state = session.issueState(returnTo)
    redirect(res, feishu.authorizeUrl(state.token), [state.cookie])
  }

  async function handleAuthCallback(req, res, url) {
    if (req.method !== 'GET') {
      fail(res, 405, 'method-not-allowed')
      return
    }
    if (!config.authEnabled) {
      redirect(res, withQuery('/', 'authError', 'login-disabled'))
      return
    }
    const code = url.searchParams.get('code')
    const state = url.searchParams.get('state')
    const stateCookie = session.readCookie(req.headers.cookie, STATE_COOKIE)
    const verified = session.verifyState(state, stateCookie)
    if (!code || !verified) {
      redirect(res, withQuery('/', 'authError', 'invalid-state'))
      return
    }
    let profile
    try {
      profile = await feishu.resolveUser(code)
    } catch (error) {
      logger.warn('[auth] Feishu code exchange failed:', error.message)
      redirect(res, withQuery('/', 'authError', 'feishu-oauth-failed'))
      return
    }
    store.upsertPlayer(profile)
    const issued = session.issueSession(profile)
    redirect(res, verified.returnTo, [issued.cookie, session.clearStateCookie()])
  }

  async function handleActions(req, res) {
    if (req.method !== 'POST') {
      fail(res, 405, 'method-not-allowed')
      return
    }
    const payload = currentSession(req)
    if (!payload) {
      fail(res, 401, 'login-required')
      return
    }
    const player = store.ensurePlayer(sessionProfile(payload))
    let body
    try {
      body = await readJson(req)
    } catch (error) {
      fail(res, error.status || 400, error.message)
      return
    }
    const result = await gameService.applyAction({
      player,
      isoA2: String(body.isoA2 || '').toUpperCase(),
      regionId: String(body.regionId || ''),
      action: String(body.action || ''),
      row: Number(body.row),
      col: Number(body.col),
      actionId: String(body.actionId || ''),
    })
    if (!result.ok) {
      fail(res, result.status, result.reason)
      return
    }
    ok(res, result)
  }

  async function handleAdminReset(req, res) {
    if (req.method !== 'POST') {
      fail(res, 405, 'method-not-allowed')
      return
    }
    const payload = currentSession(req)
    if (!payload) {
      fail(res, 401, 'login-required')
      return
    }
    const player = store.ensurePlayer(sessionProfile(payload))
    let body
    try {
      body = await readJson(req)
    } catch (error) {
      fail(res, error.status || 400, error.message)
      return
    }
    const result = await gameService.resetRegion({
      player,
      isoA2: String(body.isoA2 || '').toUpperCase(),
      regionId: String(body.regionId || ''),
      seed: typeof body.seed === 'string' ? body.seed : undefined,
    })
    if (!result.ok) {
      fail(res, result.status, result.reason)
      return
    }
    ok(res, result)
  }

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://localhost')
    const pathname = url.pathname

    try {
      if (pathname === '/api/config') {
        ok(res, publicConfig(config))
        return
      }

      if (pathname === '/api/auth/login') {
        await handleAuthLogin(req, res, url)
        return
      }

      if (pathname === '/api/auth/callback') {
        await handleAuthCallback(req, res, url)
        return
      }

      if (pathname === '/api/auth/me') {
        if (req.method !== 'GET') {
          fail(res, 405, 'method-not-allowed')
          return
        }
        const payload = currentSession(req)
        if (!payload) {
          fail(res, 401, 'login-required')
          return
        }
        const player = store.ensurePlayer(sessionProfile(payload))
        ok(res, {
          user: gameService.publicPlayer(player),
          sessionExpiresAt: payload.exp,
        })
        return
      }

      if (pathname === '/api/auth/logout') {
        if (req.method !== 'POST') {
          fail(res, 405, 'method-not-allowed')
          return
        }
        const payload = session.readSession(req.headers.cookie)
        if (payload && payload.sid) {
          store.revokeSession(payload.sid, payload.exp)
        }
        ok(
          res,
          { loggedOut: true },
          { 'Set-Cookie': [session.clearSessionCookie(), session.clearStateCookie()] },
        )
        return
      }

      if (pathname === '/api/world') {
        if (req.method !== 'GET') {
          fail(res, 405, 'method-not-allowed')
          return
        }
        const player = currentPlayer(req)
        ok(res, gameService.getWorld(player))
        return
      }

      if (pathname === '/api/actions') {
        await handleActions(req, res)
        return
      }

      if (pathname === '/api/admin/reset') {
        await handleAdminReset(req, res)
        return
      }

      const gameMatch = pathname.match(/^\/api\/game\/([A-Za-z]{2})\/([A-Za-z0-9-]{1,24})$/)
      if (gameMatch) {
        if (req.method !== 'GET') {
          fail(res, 405, 'method-not-allowed')
          return
        }
        const player = currentPlayer(req)
        const result = await gameService.getGame({
          player,
          isoA2: gameMatch[1].toUpperCase(),
          regionId: gameMatch[2],
        })
        if (!result.ok) {
          fail(res, result.status, result.reason)
          return
        }
        ok(res, result)
        return
      }

      fail(res, 404, 'not-found')
    } catch (error) {
      logger.error('[api] unhandled error', error)
      if (!res.headersSent) fail(res, error.status || 500, error.status ? error.message : 'internal-error')
      else res.end()
    }
  }

  return { handle }
}

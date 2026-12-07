import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createApp } from '../server/app.js'
import { loadConfig } from '../server/config.js'
import { createGameService } from '../server/game-service.js'
import {
  SESSION_COOKIE,
  STATE_COOKIE,
  createSessionManager,
} from '../server/session.js'
import { createStateStore } from '../server/world-state.js'

const ADMIN_ID = 'ou_admin'
const REGION = { isoA2: 'ZZ', regionId: 'r1' }

function createRegionLoader() {
  const rows = 6
  const cols = 6
  const mask = new Uint8Array(rows * cols).fill(1)
  mask[35] = 0 // bottom-right corner is ocean
  const data = {
    isoA2: REGION.isoA2,
    regionId: REGION.regionId,
    grid: { rows, cols, originLng: 0, originLat: 0, cellLng: 1, cellSizeMercator: 1 },
    mask,
    landCells: 35,
    outlines: [],
  }
  return {
    async getRegion(isoA2, regionId) {
      return isoA2 === REGION.isoA2 && regionId === REGION.regionId ? data : null
    },
  }
}

function createFakeFeishu() {
  const users = {
    'code-alice': { openId: 'ou_alice', name: 'Alice', avatarUrl: 'https://cdn/alice.png' },
    'code-bob': { openId: 'ou_bob', name: 'Bob', avatarUrl: 'https://cdn/bob.png' },
    'code-admin': { openId: ADMIN_ID, name: 'Admin', avatarUrl: '' },
  }
  return {
    authorizeUrl(state) {
      return `https://feishu.example/authorize?state=${encodeURIComponent(state)}`
    },
    async resolveUser(code) {
      const user = users[code]
      if (!user) throw new Error('unknown-code')
      return user
    },
  }
}

function setCookies(response) {
  return typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') || '']
}

function cookieValue(response, name) {
  for (const raw of setCookies(response)) {
    const first = raw.split(';')[0]
    if (first.startsWith(`${name}=`)) return first
  }
  return ''
}

function rawCookie(response, name) {
  return setCookies(response).find((raw) => raw.startsWith(`${name}=`)) || ''
}

test('Feishu login, shared world actions and identity boundaries', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'minesweeper-test-'))
  const config = loadConfig({
    PORT: '7788',
    HOST: '127.0.0.1',
    FEISHU_APP_ID: 'cli_test',
    FEISHU_APP_SECRET: 'test-secret',
    SESSION_SECRET: 'test-session-secret',
    FEISHU_ADMIN_ID: ADMIN_ID,
    OAUTH_REDIRECT_URL: 'http://127.0.0.1/api/auth/callback',
    WORLD_STATE_FILE: path.join(dir, 'world-state.json'),
  })
  const session = createSessionManager(config.session)
  const store = createStateStore({
    filePath: config.stateFile,
    saveDelayMs: 5,
    logger: { warn() {}, error() {}, log() {} },
  })
  await store.load()
  const gameService = createGameService({
    store,
    regionLoader: createRegionLoader(),
    adminId: config.feishu.adminId,
  })
  const logger = { warn() {}, error() {}, log() {} }
  const app = createApp({
    config,
    session,
    feishu: createFakeFeishu(),
    store,
    gameService,
    logger,
  })
  const server = createServer(app)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`

  async function request(pathname, { method = 'GET', cookie, body } = {}) {
    const headers = {}
    if (cookie) headers.Cookie = cookie
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    return fetch(`${base}${pathname}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    })
  }

  async function parse(response) {
    return response.json()
  }

  async function login(code) {
    const started = await request('/api/auth/login')
    assert.equal(started.status, 302)
    const stateCookie = cookieValue(started, STATE_COOKIE)
    assert.ok(stateCookie, 'login must set the oauth state cookie')
    const location = new URL(started.headers.get('location'))
    const state = location.searchParams.get('state')
    const callback = await request(
      `/api/auth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      { cookie: stateCookie },
    )
    assert.equal(callback.status, 302)
    const sessionCookie = cookieValue(callback, SESSION_COOKIE)
    assert.ok(sessionCookie, 'callback must set the session cookie')
    return { sessionCookie, callback }
  }

  function act(cookie, payload) {
    return request('/api/actions', { method: 'POST', cookie, body: payload })
  }

  try {
    await t.test('public reads need no session', async () => {
      const home = await request('/')
      assert.equal(home.status, 200)
      assert.match(home.headers.get('content-type'), /text\/html/)
      const script = await request('/js/main.js')
      assert.equal(script.status, 200)
      assert.match(script.headers.get('content-type'), /text\/javascript/)

      const world = await request('/api/world')
      assert.equal(world.status, 200)
      const worldBody = await parse(world)
      assert.deepEqual(worldBody.data.regions, {})

      const game = await request('/api/game/ZZ/r1')
      assert.equal(game.status, 200)
      const gameBody = await parse(game)
      assert.equal(gameBody.data.snapshot.status, 'ready')

      const me = await request('/api/auth/me')
      assert.equal(me.status, 401)
      const anonymousAction = await act('', {
        ...REGION,
        action: 'reveal',
        row: 0,
        col: 0,
        actionId: 'anonymous-0001',
      })
      assert.equal(anonymousAction.status, 401)
    })

    await t.test('oauth state must match its cookie', async () => {
      const started = await request('/api/auth/login')
      const stateCookie = cookieValue(started, STATE_COOKIE)
      const state = new URL(started.headers.get('location')).searchParams.get('state')
      const tampered = await request(
        `/api/auth/callback?code=code-alice&state=${encodeURIComponent(`${state}x`)}`,
        { cookie: stateCookie },
      )
      assert.equal(tampered.status, 302)
      assert.match(tampered.headers.get('location'), /authError=invalid-state/)
    })

    let aliceCookie = ''

    await t.test('alice signs in and reveals land', async () => {
      const { sessionCookie } = await login('code-alice')
      aliceCookie = sessionCookie

      const me = await parse(await request('/api/auth/me', { cookie: aliceCookie }))
      assert.equal(me.data.user.openId, 'ou_alice')
      assert.equal(me.data.user.name, 'Alice')

      const response = await act(aliceCookie, {
        ...REGION,
        action: 'reveal',
        row: 0,
        col: 0,
        actionId: 'alice-reveal-0001',
      })
      assert.equal(response.status, 200)
      const body = await parse(response)
      assert.equal(body.data.replayed, false)
      assert.equal(body.data.result.ok, true)
      assert.ok(body.data.snapshot.revealed.length > 0)
      assert.equal(body.data.snapshot.status, 'playing')

      const game = await parse(await request('/api/game/ZZ/r1'))
      const operators = Object.values(game.data.snapshot.operators)
      assert.ok(operators.length > 0)
      assert.equal(operators[0].playerId, 'ou_alice')
      assert.equal(operators[0].action, 'reveal')
    })

    await t.test('replayed action ids grant no extra progress', async () => {
      const before = await parse(await request('/api/auth/me', { cookie: aliceCookie }))
      const replay = await act(aliceCookie, {
        ...REGION,
        action: 'reveal',
        row: 0,
        col: 0,
        actionId: 'alice-reveal-0001',
      })
      assert.equal(replay.status, 200)
      const body = await parse(replay)
      assert.equal(body.data.replayed, true)
      assert.equal(body.data.result.gained, 0)
      const after = await parse(await request('/api/auth/me', { cookie: aliceCookie }))
      assert.equal(after.data.user.reveals, before.data.user.reveals)
    })

    await t.test('invalid coordinates, ocean and duplicate reveals are rejected', async () => {
      const outOfBounds = await act(aliceCookie, {
        ...REGION,
        action: 'reveal',
        row: 6,
        col: 0,
        actionId: 'alice-oob-0001',
      })
      assert.equal(outOfBounds.status, 400)
      assert.equal((await parse(outOfBounds)).desc, 'out-of-bounds')

      const ocean = await act(aliceCookie, {
        ...REGION,
        action: 'reveal',
        row: 5,
        col: 5,
        actionId: 'alice-ocean-0001',
      })
      assert.equal(ocean.status, 409)
      assert.equal((await parse(ocean)).desc, 'ocean')

      const duplicate = await act(aliceCookie, {
        ...REGION,
        action: 'reveal',
        row: 0,
        col: 0,
        actionId: 'alice-reveal-0002',
      })
      assert.equal(duplicate.status, 409)
      assert.equal((await parse(duplicate)).desc, 'already-revealed')

      const badId = await act(aliceCookie, {
        ...REGION,
        action: 'reveal',
        row: 1,
        col: 1,
        actionId: 'short',
      })
      assert.equal(badId.status, 400)
      assert.equal((await parse(badId)).desc, 'invalid-action-id')
    })

    await t.test('logout revokes the session immediately', async () => {
      const before = await parse(await request('/api/auth/me', { cookie: aliceCookie }))
      const savedReveals = before.data.user.reveals
      const logout = await request('/api/auth/logout', {
        method: 'POST',
        cookie: aliceCookie,
      })
      assert.equal(logout.status, 200)
      assert.match(rawCookie(logout, SESSION_COOKIE), /Max-Age=0/)

      const me = await request('/api/auth/me', { cookie: aliceCookie })
      assert.equal(me.status, 401)
      const write = await act(aliceCookie, {
        ...REGION,
        action: 'flag',
        row: 1,
        col: 1,
        actionId: 'alice-after-logout-01',
      })
      assert.equal(write.status, 401)

      // Signing back in with the same Feishu id restores the same player.
      const again = await login('code-alice')
      const next = await parse(await request('/api/auth/me', { cookie: again.sessionCookie }))
      assert.equal(next.data.user.openId, 'ou_alice')
      assert.equal(next.data.user.reveals, savedReveals)
    })

    await t.test('a second account keeps its own identity and cannot reset', async () => {
      const { sessionCookie } = await login('code-bob')
      const me = await parse(await request('/api/auth/me', { cookie: sessionCookie }))
      assert.equal(me.data.user.openId, 'ou_bob')
      assert.equal(me.data.user.name, 'Bob')

      const denied = await request('/api/admin/reset', {
        method: 'POST',
        cookie: sessionCookie,
        body: REGION,
      })
      assert.equal(denied.status, 403)
      assert.equal((await parse(denied)).desc, 'admin-required')
    })

    await t.test('only the admin can reset the shared region', async () => {
      const { sessionCookie } = await login('code-admin')
      const reset = await request('/api/admin/reset', {
        method: 'POST',
        cookie: sessionCookie,
        body: { ...REGION, seed: 'reset-seed-1' },
      })
      assert.equal(reset.status, 200)
      const body = await parse(reset)
      assert.equal(body.data.snapshot.status, 'ready')
      assert.equal(body.data.snapshot.seed, 'reset-seed-1')
      assert.equal(body.data.snapshot.revealed.length, 0)
    })

    await t.test('the session cookie is valid on a second instance', async () => {
      const secondSession = createSessionManager(config.session)
      const secondService = createGameService({
        store,
        regionLoader: createRegionLoader(),
        adminId: config.feishu.adminId,
      })
      const secondApp = createApp({
        config,
        session: secondSession,
        feishu: createFakeFeishu(),
        store,
        gameService: secondService,
        logger,
      })
      const secondServer = createServer(secondApp)
      await new Promise((resolve) => secondServer.listen(0, '127.0.0.1', resolve))
      try {
        const { sessionCookie } = await login('code-alice')
        const port = secondServer.address().port
        const response = await fetch(`http://127.0.0.1:${port}/api/auth/me`, {
          headers: { Cookie: sessionCookie },
        })
        assert.equal(response.status, 200)
        const body = await response.json()
        assert.equal(body.data.user.openId, 'ou_alice')
      } finally {
        await new Promise((resolve) => secondServer.close(resolve))
      }
    })
  } finally {
    await store.flush()
    await new Promise((resolve) => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})

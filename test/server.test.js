import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'

import { createApp } from '../server/app.js'
import { loadConfig } from '../server/config.js'
import { createEmailAuth } from '../server/email-auth.js'
import { createGameService } from '../server/game-service.js'
import { createPresenceService } from '../server/presence.js'
import { SESSION_COOKIE, createSessionManager } from '../server/session.js'
import { createStateStore } from '../server/world-state.js'

const ADMIN_EMAIL = 'admin@example.com'
const REGION = { isoA2: 'ZZ', regionId: 'r1' }
const silentLogger = { info() {}, warn() {}, error() {}, log() {} }

function playerIdFor(email) {
  return `u_${createHash('sha256').update(email).digest('hex').slice(0, 24)}`
}

function regionData(regionId) {
  const rows = 6
  const cols = 6
  const mask = new Uint8Array(rows * cols).fill(1)
  mask[35] = 0 // bottom-right corner is ocean
  return {
    isoA2: REGION.isoA2,
    regionId,
    grid: { rows, cols, originLng: 0, originLat: 0, cellLng: 1, cellSizeMercator: 1 },
    mask,
    landCells: 35,
    outlines: [],
  }
}

function createRegionLoader() {
  const regions = new Map([
    [REGION.regionId, regionData(REGION.regionId)],
    ['r2', regionData('r2')],
  ])
  return {
    async getRegion(isoA2, regionId) {
      if (isoA2 !== REGION.isoA2) return null
      return regions.get(regionId) || null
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

async function buildApp({
  filePath,
  store,
  adminEmails = [ADMIN_EMAIL],
  authEnabled = true,
  presence = createPresenceService(),
}) {
  const config = loadConfig({
    PORT: '7788',
    HOST: '127.0.0.1',
    AUTH_ENABLED: String(authEnabled),
    ADMIN_EMAILS: adminEmails.join(','),
    EMAIL_DEV_MODE: 'true',
    SESSION_SECRET: 'test-session-secret',
    WORLD_STATE_FILE: filePath,
  })
  const session = createSessionManager(config.session)
  const emailAuth = createEmailAuth({ store, devMode: true, logger: silentLogger })
  const gameService = createGameService({
    store,
    regionLoader: createRegionLoader(),
    adminEmails: new Set(config.adminEmails),
    presence,
  })
  const app = createApp({
    config,
    session,
    emailAuth,
    store,
    gameService,
    presence,
    logger: silentLogger,
  })
  return { config, session, emailAuth, gameService, presence, app, store }
}

test('email registration, shared world actions and identity boundaries', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'minesweeper-test-'))
  const filePath = path.join(dir, 'world-state.json')
  const store = createStateStore({
    filePath,
    saveDelayMs: 5,
    logger: silentLogger,
  })
  await store.load()

  const { config, emailAuth, gameService, app } = await buildApp({ filePath, store })
  const server = createServer(app)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`

  async function request(pathname, { method = 'GET', cookie, body, port } = {}) {
    const headers = {}
    if (cookie) headers.Cookie = cookie
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const target = port ? `http://127.0.0.1:${port}` : base
    return fetch(`${target}${pathname}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    })
  }

  async function parse(response) {
    return response.json()
  }

  async function requestCode(email) {
    const response = await request('/api/auth/email/code', {
      method: 'POST',
      body: { email },
    })
    const body = await parse(response)
    return { response, body }
  }

  async function register(email, password, name) {
    const { response: codeResponse, body: codeBody } = await requestCode(email)
    assert.equal(codeResponse.status, 200)
    const response = await request('/api/auth/email/register', {
      method: 'POST',
      body: { email, code: codeBody.data.devCode, password, name },
    })
    const body = await parse(response)
    return { response, body, cookie: cookieValue(response, SESSION_COOKIE) }
  }

  async function login(email, password) {
    const response = await request('/api/auth/email/login', {
      method: 'POST',
      body: { email, password },
    })
    const body = await parse(response)
    return { response, body, cookie: cookieValue(response, SESSION_COOKIE) }
  }

  function act(cookie, payload, port) {
    return request('/api/actions', { method: 'POST', cookie, body: payload, port })
  }

  try {
    let aliceCookie = ''

    await t.test('public reads need no session', async () => {
      const home = await request('/')
      assert.equal(home.status, 200)
      assert.match(home.headers.get('content-type'), /text\/html/)
      const script = await request('/js/main.js')
      assert.equal(script.status, 200)
      assert.match(script.headers.get('content-type'), /text\/javascript/)

      const world = await request('/api/world')
      assert.equal(world.status, 200)
      assert.deepEqual((await parse(world)).data.regions, {})

      const game = await request('/api/game/ZZ/r1')
      assert.equal(game.status, 200)
      assert.equal((await parse(game)).data.snapshot.status, 'ready')

      const configBody = await parse(await request('/api/config'))
      assert.equal(configBody.data.authEnabled, true)
      assert.equal(configBody.data.emailDevMode, true)

      assert.equal((await request('/api/auth/me')).status, 401)
      const anonymousAction = await act('', {
        ...REGION,
        action: 'reveal',
        row: 0,
        col: 0,
        actionId: 'anonymous-0001',
      })
      assert.equal(anonymousAction.status, 401)
      assert.equal((await parse(anonymousAction)).desc, 'login-required')
    })

    await t.test('code requests validate the address and are rate limited', async () => {
      const invalid = await requestCode('not-an-email')
      assert.equal(invalid.response.status, 400)
      assert.equal(invalid.body.desc, 'invalid-email')

      const first = await requestCode('rate@example.com')
      assert.equal(first.response.status, 200)
      assert.match(String(first.body.data.devCode), /^\d{6}$/)

      const second = await requestCode('rate@example.com')
      assert.equal(second.response.status, 429)
      assert.equal(second.body.desc, 'code-too-frequent')
    })

    await t.test('registration verifies the code and signs the account in', async () => {
      const weak = await register('weak@example.com', 'short', 'Weak')
      assert.equal(weak.response.status, 400)
      assert.equal(weak.body.desc, 'weak-password')

      const { response: codeResponse, body: codeBody } = await requestCode('wrong@example.com')
      assert.equal(codeResponse.status, 200)
      const actual = codeBody.data.devCode
      const wrong = actual === '000000' ? '000001' : '000000'
      const rejected = await request(
        '/api/auth/email/register',
        {
          method: 'POST',
          body: { email: 'wrong@example.com', code: wrong, password: 'password123', name: '' },
        },
      )
      assert.equal(rejected.status, 400)
      assert.equal((await parse(rejected)).desc, 'code-invalid')

      const alice = await register('alice@example.com', 'password123', 'Alice')
      assert.equal(alice.response.status, 200)
      assert.ok(alice.cookie, 'registration must set the session cookie')
      aliceCookie = alice.cookie
      assert.equal(alice.body.data.user.email, 'alice@example.com')
      assert.equal(alice.body.data.user.name, 'Alice')

      const me = await parse(await request('/api/auth/me', { cookie: aliceCookie }))
      assert.equal(me.data.user.openId, playerIdFor('alice@example.com'))
      assert.equal(me.data.user.email, 'alice@example.com')
      assert.equal(me.data.user.isAdmin, false)

      const duplicate = await request('/api/auth/email/register', {
        method: 'POST',
        body: { email: 'alice@example.com', code: '123456', password: 'password123', name: '' },
      })
      assert.equal(duplicate.status, 409)
      assert.equal((await parse(duplicate)).desc, 'email-exists')
    })

    await t.test('alice reveals land and action ids replay safely', async () => {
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
      assert.ok(body.data.snapshot.revealed.length > 0)

      const game = await parse(await request('/api/game/ZZ/r1'))
      const operators = Object.values(game.data.snapshot.operators)
      assert.ok(operators.length > 0)
      assert.equal(operators[0].playerId, playerIdFor('alice@example.com'))

      const before = await parse(await request('/api/auth/me', { cookie: aliceCookie }))
      const replay = await act(aliceCookie, {
        ...REGION,
        action: 'reveal',
        row: 0,
        col: 0,
        actionId: 'alice-reveal-0001',
      })
      const replayBody = await parse(replay)
      assert.equal(replayBody.data.replayed, true)
      assert.equal(replayBody.data.result.gained, 0)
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

    await t.test('logout revokes the session, password login restores the player', async () => {
      const before = await parse(await request('/api/auth/me', { cookie: aliceCookie }))
      const savedReveals = before.data.user.reveals

      const wrong = await login('alice@example.com', 'bad-password')
      assert.equal(wrong.response.status, 401)
      assert.equal(wrong.body.desc, 'invalid-credentials')

      const logout = await request('/api/auth/logout', {
        method: 'POST',
        cookie: aliceCookie,
      })
      assert.equal(logout.status, 200)
      assert.match(rawCookie(logout, SESSION_COOKIE), /Max-Age=0/)

      assert.equal((await request('/api/auth/me', { cookie: aliceCookie })).status, 401)
      const write = await act(aliceCookie, {
        ...REGION,
        action: 'flag',
        row: 1,
        col: 1,
        actionId: 'alice-after-logout-01',
      })
      assert.equal(write.status, 401)

      const again = await login('alice@example.com', 'password123')
      assert.equal(again.response.status, 200)
      assert.ok(again.cookie)
      aliceCookie = again.cookie
      const next = await parse(await request('/api/auth/me', { cookie: aliceCookie }))
      assert.equal(next.data.user.openId, playerIdFor('alice@example.com'))
      assert.equal(next.data.user.reveals, savedReveals)
    })

    await t.test('a second account keeps its own identity and cannot reset', async () => {
      const bob = await register('bob@example.com', 'password456', 'Bob')
      assert.equal(bob.response.status, 200)
      const me = await parse(await request('/api/auth/me', { cookie: bob.cookie }))
      assert.equal(me.data.user.openId, playerIdFor('bob@example.com'))
      assert.equal(me.data.user.name, 'Bob')

      const denied = await request('/api/admin/reset', {
        method: 'POST',
        cookie: bob.cookie,
        body: REGION,
      })
      assert.equal(denied.status, 403)
      assert.equal((await parse(denied)).desc, 'admin-required')
    })

    await t.test('only the admin email can reset the shared region', async () => {
      const admin = await register(ADMIN_EMAIL, 'password789', 'Admin')
      assert.equal(admin.response.status, 200)
      const reset = await request('/api/admin/reset', {
        method: 'POST',
        cookie: admin.cookie,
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
        adminEmails: new Set(config.adminEmails),
      })
      const secondApp = createApp({
        config,
        session: secondSession,
        emailAuth,
        store,
        gameService: secondService,
        logger: silentLogger,
      })
      const secondServer = createServer(secondApp)
      await new Promise((resolve) => secondServer.listen(0, '127.0.0.1', resolve))
      try {
        const port = secondServer.address().port
        const response = await request('/api/auth/me', { cookie: aliceCookie, port })
        assert.equal(response.status, 200)
        const body = await parse(response)
        assert.equal(body.data.user.openId, playerIdFor('alice@example.com'))
      } finally {
        await new Promise((resolve) => secondServer.close(resolve))
      }
    })

    await t.test('guest mode allows anonymous actions but still blocks reset', async () => {
      const guest = await buildApp({ filePath, store, authEnabled: false })
      const guestServer = createServer(guest.app)
      await new Promise((resolve) => guestServer.listen(0, '127.0.0.1', resolve))
      try {
        const port = guestServer.address().port
        const configBody = await parse(await request('/api/config', { port }))
        assert.equal(configBody.data.authEnabled, false)

        const me = await request('/api/auth/me', { port })
        assert.equal(me.status, 200)
        const meBody = await parse(me)
        assert.equal(meBody.data.user.openId, 'guest')

        const action = await act(
          '',
          {
            ...REGION,
            action: 'reveal',
            row: 1,
            col: 1,
            actionId: 'guest-reveal-0001',
          },
          port,
        )
        assert.equal(action.status, 200)
        assert.equal((await parse(action)).data.result.ok, true)

        const reset = await request('/api/admin/reset', {
          method: 'POST',
          body: REGION,
          port,
        })
        assert.equal(reset.status, 403)
        assert.equal((await parse(reset)).desc, 'admin-required')
      } finally {
        await new Promise((resolve) => guestServer.close(resolve))
      }
    })
  } finally {
    await store.flush()
    await new Promise((resolve) => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})

test('presence aggregation, region ownership, spectating and profile privacy', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'minesweeper-presence-'))
  const filePath = path.join(dir, 'world-state.json')
  const store = createStateStore({ filePath, saveDelayMs: 5, logger: silentLogger })
  await store.load()
  const presence = createPresenceService()
  const { app } = await buildApp({ filePath, store, presence })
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

  async function register(email, password, name) {
    const codeResponse = await request('/api/auth/email/code', {
      method: 'POST',
      body: { email },
    })
    const code = (await parse(codeResponse)).data.devCode
    const response = await request('/api/auth/email/register', {
      method: 'POST',
      body: { email, code, password, name },
    })
    return { response, cookie: cookieValue(response, SESSION_COOKIE) }
  }

  async function act(cookie, body, actionId) {
    const response = await request('/api/actions', {
      method: 'POST',
      cookie,
      body: { ...body, actionId },
    })
    return { response, body: await parse(response) }
  }

  await t.test('one identity across two tabs stays a single online player', async () => {
    const enter = await request('/api/regions/enter', {
      method: 'POST',
      body: { ...REGION, clientId: 'alice-tab-1' },
    })
    assert.equal(enter.status, 401)

    const alice = await register('alice@example.com', 'password123', 'Alice')
    const enterMine = await request('/api/regions/enter', {
      method: 'POST',
      cookie: alice.cookie,
      body: { ...REGION, clientId: 'alice-tab-1' },
    })
    assert.equal(enterMine.status, 200)
    assert.equal((await parse(enterMine)).data.role, 'operator')

    for (const clientId of ['alice-tab-1', 'alice-tab-2']) {
      const beat = await request('/api/presence/heartbeat', {
        method: 'POST',
        cookie: alice.cookie,
        body: { ...REGION, clientId },
      })
      assert.equal(beat.status, 200)
    }

    const online = await parse(await request('/api/presence'))
    assert.equal(online.data.total, 1)
    assert.equal(online.data.online[0].openId, playerIdFor('alice@example.com'))
    assert.equal(online.data.online[0].region.isoA2, REGION.isoA2)
    assert.equal(online.data.online[0].region.role, 'operator')
    assert.ok(online.data.online[0].score >= 0)

    // Closing one tab must not take the player offline while another lives.
    const leaveOne = await request('/api/presence/leave', {
      method: 'POST',
      cookie: alice.cookie,
      body: { clientId: 'alice-tab-1' },
    })
    assert.equal(leaveOne.status, 200)
    assert.equal((await parse(await request('/api/presence'))).data.total, 1)
    assert.equal(presence.operatorOf('ZZ:r1').openId, playerIdFor('alice@example.com'))
  })

  await t.test('a spectator is read-only and the server rejects its actions', async () => {
    const bob = await register('bob@example.com', 'password456', 'Bob')
    const aliceId = playerIdFor('alice@example.com')

    const enterAsBob = await request('/api/regions/enter', {
      method: 'POST',
      cookie: bob.cookie,
      body: { ...REGION, clientId: 'bob-tab-1' },
    })
    const enterBody = await parse(enterAsBob)
    assert.equal(enterAsBob.status, 200)
    assert.equal(enterBody.data.role, 'spectator')
    assert.equal(enterBody.data.operator.openId, aliceId)

    const blocked = await act(bob.cookie, { ...REGION, action: 'reveal', row: 0, col: 0 }, 'bob-blocked-0001')
    assert.equal(blocked.response.status, 403)
    assert.equal(blocked.body.desc, 'not-operator')

    const aliceCookie = cookieValue(
      await request('/api/auth/email/login', {
        method: 'POST',
        body: { email: 'alice@example.com', password: 'password123' },
      }),
      SESSION_COOKIE,
    )
    const allowed = await act(aliceCookie, { ...REGION, action: 'reveal', row: 0, col: 0 }, 'alice-open-0001')
    assert.equal(allowed.response.status, 200)
    assert.equal(allowed.body.data.result.ok, true)
  })

  await t.test('different regions can be operated at the same time', async () => {
    const bobCookie = cookieValue(
      await request('/api/auth/email/login', {
        method: 'POST',
        body: { email: 'bob@example.com', password: 'password456' },
      }),
      SESSION_COOKIE,
    )
    const bobEnter = await request('/api/regions/enter', {
      method: 'POST',
      cookie: bobCookie,
      body: { isoA2: REGION.isoA2, regionId: 'r2', clientId: 'bob-tab-1' },
    })
    assert.equal((await parse(bobEnter)).data.role, 'operator')

    const aliceCookie = cookieValue(
      await request('/api/auth/email/login', {
        method: 'POST',
        body: { email: 'alice@example.com', password: 'password123' },
      }),
      SESSION_COOKIE,
    )
    const before = await parse(await request(`/api/game/${REGION.isoA2}/${REGION.regionId}`))
    const snapshot = before.data.snapshot
    const revealed = new Set(snapshot.revealed)
    const flagged = new Set(snapshot.flagged)
    let target = null
    for (let index = 0; index < snapshot.rows * snapshot.cols; index += 1) {
      if (revealed.has(index) || flagged.has(index) || index === 35) continue
      target = { row: Math.floor(index / snapshot.cols), col: index % snapshot.cols }
      break
    }
    assert.ok(target, 'a fresh cell must remain in the first region')
    const aliceAct = await act(
      aliceCookie,
      { ...REGION, action: 'reveal', row: target.row, col: target.col },
      'alice-open-0002',
    )
    const bobAct = await act(
      bobCookie,
      { isoA2: REGION.isoA2, regionId: 'r2', action: 'reveal', row: 1, col: 1 },
      'bob-open-0002',
    )
    assert.equal(aliceAct.response.status, 200)
    assert.equal(bobAct.response.status, 200)
    assert.equal(presence.operatorOf('ZZ:r1').openId, playerIdFor('alice@example.com'))
    assert.equal(presence.operatorOf('ZZ:r2').openId, playerIdFor('bob@example.com'))
  })

  await t.test('leaving releases the region and the next player keeps the progress', async () => {
    const aliceCookie = cookieValue(
      await request('/api/auth/email/login', {
        method: 'POST',
        body: { email: 'alice@example.com', password: 'password123' },
      }),
      SESSION_COOKIE,
    )
    const before = await parse(await request(`/api/game/${REGION.isoA2}/${REGION.regionId}`))
    assert.ok(before.data.snapshot.revealedCount > 0)

    const leave = await request('/api/presence/leave', {
      method: 'POST',
      cookie: aliceCookie,
      body: { ...REGION, clientId: 'alice-tab-2' },
    })
    assert.equal(leave.status, 200)
    assert.equal(presence.operatorOf('ZZ:r1'), null)

    const bobCookie = cookieValue(
      await request('/api/auth/email/login', {
        method: 'POST',
        body: { email: 'bob@example.com', password: 'password456' },
      }),
      SESSION_COOKIE,
    )
    const relay = await request('/api/regions/enter', {
      method: 'POST',
      cookie: bobCookie,
      body: { ...REGION, clientId: 'bob-tab-1' },
    })
    const relayBody = await parse(relay)
    assert.equal(relayBody.data.role, 'operator')
    assert.equal(relayBody.data.snapshot.revealedCount, before.data.snapshot.revealedCount)
  })

  await t.test('profile is public by default and can be switched to limited', async () => {
    const aliceId = playerIdFor('alice@example.com')
    const aliceCookie = cookieValue(
      await request('/api/auth/email/login', {
        method: 'POST',
        body: { email: 'alice@example.com', password: 'password123' },
      }),
      SESSION_COOKIE,
    )
    const bobCookie = cookieValue(
      await request('/api/auth/email/login', {
        method: 'POST',
        body: { email: 'bob@example.com', password: 'password456' },
      }),
      SESSION_COOKIE,
    )

    const own = await parse(await request(`/api/players/${aliceId}`, { cookie: aliceCookie }))
    assert.equal(own.data.profile.isMe, true)
    assert.equal(own.data.profile.limited, false)
    assert.equal(own.data.profile.email, 'alice@example.com')
    assert.ok(own.data.profile.regions.length > 0)
    assert.equal(own.data.profile.regions[0].isoA2, REGION.isoA2)

    const publicView = await parse(await request(`/api/players/${aliceId}`, { cookie: bobCookie }))
    assert.equal(publicView.data.profile.limited, false)
    assert.equal(publicView.data.profile.email, '')
    assert.ok(publicView.data.profile.regions.length > 0)

    const update = await request('/api/settings/privacy', {
      method: 'POST',
      cookie: aliceCookie,
      body: { publicProfile: false },
    })
    assert.equal(update.status, 200)

    const limited = await parse(await request(`/api/players/${aliceId}`, { cookie: bobCookie }))
    assert.equal(limited.data.profile.limited, true)
    assert.equal(limited.data.profile.publicProfile, false)
    assert.equal(limited.data.profile.score, own.data.profile.score)
    assert.equal(limited.data.profile.regions, undefined)

    const stillOwn = await parse(await request(`/api/players/${aliceId}`, { cookie: aliceCookie }))
    assert.equal(stillOwn.data.profile.limited, false)
    assert.ok(stillOwn.data.profile.regions.length > 0)
  })

  await t.test('profile editing updates nickname and avatar and survives re-login', async () => {
    const aliceCookie = cookieValue(
      await request('/api/auth/email/login', {
        method: 'POST',
        body: { email: 'alice@example.com', password: 'password123' },
      }),
      SESSION_COOKIE,
    )
    const bobCookie = cookieValue(
      await request('/api/auth/email/login', {
        method: 'POST',
        body: { email: 'bob@example.com', password: 'password456' },
      }),
      SESSION_COOKIE,
    )
    const aliceId = playerIdFor('alice@example.com')
    const avatar = 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='

    const empty = await request('/api/settings/profile', {
      method: 'POST',
      cookie: aliceCookie,
      body: {},
    })
    assert.equal(empty.status, 400)

    const badName = await request('/api/settings/profile', {
      method: 'POST',
      cookie: aliceCookie,
      body: { name: '   ' },
    })
    assert.equal(badName.status, 400)
    assert.equal((await parse(badName)).desc, 'invalid-name')

    const badAvatar = await request('/api/settings/profile', {
      method: 'POST',
      cookie: aliceCookie,
      body: { name: 'Alice', avatarUrl: 'https://example.com/x.png' },
    })
    assert.equal(badAvatar.status, 400)
    assert.equal((await parse(badAvatar)).desc, 'invalid-avatar')

    const saved = await request('/api/settings/profile', {
      method: 'POST',
      cookie: aliceCookie,
      body: { name: 'Alice 新名字', avatarUrl: avatar },
    })
    assert.equal(saved.status, 200)
    const savedPlayer = (await parse(saved)).data.player
    assert.equal(savedPlayer.name, 'Alice 新名字')
    assert.equal(savedPlayer.avatarUrl, avatar)

    const seen = await parse(await request(`/api/players/${aliceId}`, { cookie: bobCookie }))
    assert.equal(seen.data.profile.name, 'Alice 新名字')
    assert.equal(seen.data.profile.avatarUrl, avatar)

    // Re-login replays the account name, so the edited name must persist there too.
    const relogin = await parse(
      await request('/api/auth/email/login', {
        method: 'POST',
        body: { email: 'alice@example.com', password: 'password123' },
      }),
    )
    assert.equal(relogin.data.user.name, 'Alice 新名字')
    assert.equal(relogin.data.user.avatarUrl, avatar)
  })

  await t.test('stale presence expires and frees the region', () => {
    let clock = 1000
    const shortLived = createPresenceService({ ttlMs: 1000, now: () => clock })
    shortLived.enter({ openId: 'p1', clientId: 'tab-1', isoA2: 'ZZ', regionId: 'r9' })
    shortLived.heartbeat({ openId: 'p1', clientId: 'tab-1', region: { key: 'ZZ:r9', isoA2: 'ZZ', regionId: 'r9' } })
    assert.equal(shortLived.operatorOf('ZZ:r9').openId, 'p1')
    assert.equal(shortLived.online().length, 1)

    clock += 1500
    assert.equal(shortLived.operatorOf('ZZ:r9'), null)
    assert.equal(shortLived.online().length, 0)
    assert.equal(shortLived.enter({ openId: 'p2', clientId: 'tab-2', isoA2: 'ZZ', regionId: 'r9' }).role, 'operator')
  })

  await store.flush()
  await new Promise((resolve) => server.close(resolve))
  await rm(dir, { recursive: true, force: true })
})

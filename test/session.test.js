import test from 'node:test'
import assert from 'node:assert/strict'
import {
  STATE_COOKIE,
  SESSION_COOKIE,
  createSessionManager,
  sanitizeReturnTo,
} from '../server/session.js'

test('signed session survives an instance switch and rejects tampering', () => {
  const clock = { now: 1_700_000_000_000 }
  const first = createSessionManager({
    secret: 'shared-secret',
    ttlHours: 1,
    secure: true,
    now: () => clock.now,
  })
  const issued = first.issueSession({ openId: 'ou_a', name: 'Alice', avatarUrl: 'https://a' })
  assert.ok(issued.sid)
  assert.match(issued.cookie, new RegExp(`^${SESSION_COOKIE}=`))
  assert.match(issued.cookie, /HttpOnly/)
  assert.match(issued.cookie, /SameSite=Lax/)
  assert.match(issued.cookie, /Secure/)

  // A second instance with the same secret validates the cookie unchanged.
  const second = createSessionManager({
    secret: 'shared-secret',
    ttlHours: 1,
    secure: true,
    now: () => clock.now,
  })
  const payload = second.readSession(issued.cookie)
  assert.equal(payload.openId, 'ou_a')
  assert.equal(payload.sid, issued.sid)

  const otherSecret = createSessionManager({
    secret: 'different-secret',
    ttlHours: 1,
    secure: true,
    now: () => clock.now,
  })
  assert.equal(otherSecret.readSession(issued.cookie), null)

  const token = first.readCookie(issued.cookie, SESSION_COOKIE)
  const tamperedToken = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`
  assert.equal(second.readSession(`${SESSION_COOKIE}=${tamperedToken}`), null)
})

test('expired sessions are rejected', () => {
  const clock = { now: 1_700_000_000_000 }
  const manager = createSessionManager({
    secret: 'secret',
    ttlHours: 1,
    secure: false,
    now: () => clock.now,
  })
  const issued = manager.issueSession({ openId: 'ou_a', name: 'Alice' })
  assert.ok(manager.readSession(issued.cookie))
  clock.now += 2 * 60 * 60 * 1000
  assert.equal(manager.readSession(issued.cookie), null)
})

test('oauth state is bound to its cookie and sanitises return paths', () => {
  const manager = createSessionManager({ secret: 'secret', ttlHours: 1, secure: true })
  const state = manager.issueState('/country/JP')
  const cookieValue = manager.readCookie(state.cookie, STATE_COOKIE)
  assert.equal(cookieValue, state.token)

  const verified = manager.verifyState(state.token, cookieValue)
  assert.deepEqual(verified, { returnTo: '/country/JP' })

  assert.equal(manager.verifyState(state.token, 'other-cookie'), null)
  assert.equal(manager.verifyState(state.token.replace(/.$/, 'x'), cookieValue), null)

  assert.equal(sanitizeReturnTo('//evil.example'), '/')
  assert.equal(sanitizeReturnTo('https://evil.example'), '/')
  assert.equal(sanitizeReturnTo('/safe'), '/safe')
})

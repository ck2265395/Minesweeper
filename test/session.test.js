import test from 'node:test'
import assert from 'node:assert/strict'
import { SESSION_COOKIE, createSessionManager } from '../server/session.js'

test('signed session survives an instance switch and rejects tampering', () => {
  const clock = { now: 1_700_000_000_000 }
  const first = createSessionManager({
    secret: 'shared-secret',
    ttlHours: 1,
    secure: true,
    now: () => clock.now,
  })
  const issued = first.issueSession({
    openId: 'u_alice',
    email: 'alice@example.com',
    name: 'Alice',
  })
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
  assert.equal(payload.openId, 'u_alice')
  assert.equal(payload.email, 'alice@example.com')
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
  const issued = manager.issueSession({ openId: 'u_alice', email: 'alice@example.com' })
  assert.ok(manager.readSession(issued.cookie))
  clock.now += 2 * 60 * 60 * 1000
  assert.equal(manager.readSession(issued.cookie), null)
})

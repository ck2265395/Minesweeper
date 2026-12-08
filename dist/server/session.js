// Stateless signed cookies. The session cookie is verified by signature and
// expiry only, so any instance sharing SESSION_SECRET can validate it after a
// restart or a load-balancer switch. Logout revocations live in the shared
// world state file and are checked by the API layer.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const SESSION_COOKIE = 'ms_session'

const MIN_TTL_MS = 60 * 1000
const MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000

function base64url(value) {
  return Buffer.from(value).toString('base64url')
}

function signBody(body, secret) {
  return createHmac('sha256', secret).update(body).digest('base64url')
}

function encodeToken(payload, secret) {
  const body = base64url(JSON.stringify(payload))
  return `${body}.${signBody(body, secret)}`
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left))
  const b = Buffer.from(String(right))
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function decodeToken(token, secret, nowMs) {
  if (typeof token !== 'string' || token.length > 4096) return null
  const separator = token.lastIndexOf('.')
  if (separator <= 0) return null
  const body = token.slice(0, separator)
  const signature = token.slice(separator + 1)
  if (!safeEqual(signature, signBody(body, secret))) return null
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    if (!payload || typeof payload !== 'object') return null
    if (!Number.isFinite(payload.exp) || payload.exp <= nowMs) return null
    return payload
  } catch (error) {
    return null
  }
}

export function readCookie(cookieHeader, name) {
  if (typeof cookieHeader !== 'string' || !cookieHeader) return ''
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0) continue
    if (part.slice(0, separator).trim() !== name) continue
    return decodeURIComponent(part.slice(separator + 1).trim())
  }
  return ''
}

function serializeCookie(name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax']
  if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`)
  if (options.expires) parts.push(`Expires=${new Date(options.expires).toUTCString()}`)
  if (options.secure) parts.push('Secure')
  return parts.join('; ')
}

export function createSessionManager({ secret, ttlHours, secure, now = () => Date.now() }) {
  const ttlMs = Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, Number(ttlHours) * 60 * 60 * 1000))

  function issueSession(profile) {
    const issuedAt = now()
    const expiresAt = issuedAt + ttlMs
    const sid = randomBytes(18).toString('hex')
    const payload = {
      sid,
      openId: profile.openId,
      email: profile.email || '',
      name: profile.name || '',
      avatarUrl: profile.avatarUrl || '',
      iat: issuedAt,
      exp: expiresAt,
    }
    return {
      sid,
      expiresAt,
      token: encodeToken(payload, secret),
      cookie: serializeCookie(SESSION_COOKIE, encodeToken(payload, secret), {
        maxAge: ttlMs / 1000,
        expires: expiresAt,
        secure,
      }),
    }
  }

  function readSession(cookieHeader) {
    return decodeToken(readCookie(cookieHeader, SESSION_COOKIE), secret, now())
  }

  function clearSessionCookie() {
    return serializeCookie(SESSION_COOKIE, '', { maxAge: 0, secure })
  }

  return {
    issueSession,
    readSession,
    clearSessionCookie,
    readCookie: (header, name) => readCookie(header, name),
    ttlMs,
  }
}

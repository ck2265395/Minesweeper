// Email-code registration followed by password sign-in. Accounts live in the
// world state file; one-time codes stay in memory and expire after ten minutes.

import { createHash, randomBytes, randomInt, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCallback)

const CODE_TTL_MS = 10 * 60 * 1000
const CODE_COOLDOWN_MS = 60 * 1000
const CODE_HOURLY_LIMIT = 5
const CODE_MAX_ATTEMPTS = 5
const LOGIN_WINDOW_MS = 15 * 60 * 1000
const LOGIN_MAX_FAILURES = 10
const PASSWORD_MIN_LENGTH = 8
const PASSWORD_MAX_LENGTH = 72
const KEY_LENGTH = 64
const NAME_MAX_LENGTH = 24
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export function normalizeEmail(value) {
  return String(value ?? '').trim().toLowerCase()
}

export function isValidEmail(email) {
  return email.length <= 254 && EMAIL_PATTERN.test(email)
}

export function playerIdForEmail(email) {
  return `u_${createHash('sha256').update(email).digest('hex').slice(0, 24)}`
}

export function displayNameForEmail(email) {
  const local = email.split('@')[0] || '玩家'
  return local.slice(0, NAME_MAX_LENGTH)
}

async function deriveKey(password, salt) {
  return scrypt(password, salt, KEY_LENGTH)
}

export async function hashPassword(password) {
  const salt = randomBytes(16)
  const key = await deriveKey(password, salt)
  return { salt: salt.toString('hex'), hash: key.toString('hex') }
}

export async function verifyPassword(password, user) {
  if (!user || typeof user.salt !== 'string' || typeof user.hash !== 'string') return false
  const key = await deriveKey(password, Buffer.from(user.salt, 'hex'))
  const expected = Buffer.from(user.hash, 'hex')
  return key.length === expected.length && timingSafeEqual(key, expected)
}

export function createEmailAuth({ store, devMode = true, logger = console, now = () => Date.now() }) {
  // email -> { code, expiresAt, attempts, sentAt[] , lastSentAt }
  const codes = new Map()
  // email -> { times[] } failed password attempts inside the window
  const failures = new Map()

  function failure(status, reason) {
    return { ok: false, status, reason }
  }

  function requestCode(rawEmail) {
    const email = normalizeEmail(rawEmail)
    if (!isValidEmail(email)) return failure(400, 'invalid-email')

    const at = now()
    const previous = codes.get(email)
    if (previous && at - previous.lastSentAt < CODE_COOLDOWN_MS) {
      return failure(429, 'code-too-frequent')
    }
    const recent = previous
      ? previous.sentAt.filter((time) => at - time < 60 * 60 * 1000)
      : []
    if (recent.length >= CODE_HOURLY_LIMIT) return failure(429, 'code-rate-limited')

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    codes.set(email, {
      code,
      expiresAt: at + CODE_TTL_MS,
      attempts: 0,
      lastSentAt: at,
      sentAt: [...recent, at],
    })
    if (devMode) logger.info(`[auth] 邮箱验证码 ${email}: ${code}（10 分钟内有效）`)
    return { ok: true, devCode: devMode ? code : undefined }
  }

  function consumeCode(email, rawCode) {
    const entry = codes.get(email)
    if (!entry) return failure(400, 'code-missing')
    if (entry.expiresAt <= now()) {
      codes.delete(email)
      return failure(400, 'code-expired')
    }
    if (entry.attempts >= CODE_MAX_ATTEMPTS) {
      codes.delete(email)
      return failure(429, 'code-locked')
    }
    entry.attempts += 1
    if (String(rawCode) !== entry.code) return failure(400, 'code-invalid')
    codes.delete(email)
    return { ok: true }
  }

  async function register({ email: rawEmail, code, password, name }) {
    const email = normalizeEmail(rawEmail)
    if (!isValidEmail(email)) return failure(400, 'invalid-email')
    if (!/^\d{6}$/.test(String(code ?? ''))) return failure(400, 'invalid-code')
    if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) {
      return failure(400, 'weak-password')
    }
    if (password.length > PASSWORD_MAX_LENGTH) return failure(400, 'weak-password')
    if (store.findUser(email)) return failure(409, 'email-exists')

    const verified = consumeCode(email, code)
    if (!verified.ok) return verified

    const secret = await hashPassword(password)
    const at = now()
    const user = {
      email,
      playerId: playerIdForEmail(email),
      name: String(name ?? '').trim().slice(0, NAME_MAX_LENGTH) || displayNameForEmail(email),
      salt: secret.salt,
      hash: secret.hash,
      createdAt: at,
      lastLoginAt: at,
    }
    store.saveUser(user)
    return { ok: true, user }
  }

  async function login({ email: rawEmail, password }) {
    const email = normalizeEmail(rawEmail)
    if (!isValidEmail(email) || typeof password !== 'string' || password.length === 0) {
      return failure(401, 'invalid-credentials')
    }

    const at = now()
    const previous = failures.get(email)
    const recent = previous ? previous.times.filter((time) => at - time < LOGIN_WINDOW_MS) : []
    if (recent.length >= LOGIN_MAX_FAILURES) {
      failures.set(email, { times: recent })
      return failure(429, 'too-many-attempts')
    }

    const user = store.findUser(email)
    const matches = await verifyPassword(password, user)
    if (!user || !matches) {
      recent.push(at)
      failures.set(email, { times: recent })
      return failure(401, 'invalid-credentials')
    }

    failures.delete(email)
    user.lastLoginAt = at
    store.saveUser(user)
    return { ok: true, user }
  }

  return { requestCode, register, login }
}

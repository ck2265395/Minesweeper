// Reads all deployment settings from environment variables and exposes a
// sanitised subset to the browser. Secrets never leave this module.

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = path.resolve(CURRENT_DIR, '..')
const DEFAULT_PORT = 7788
const DEFAULT_HOST = '127.0.0.1'
const DEFAULT_TTL_HOURS = 24 * 7
const DEFAULT_PRESENCE_RENEW_MS = 5 * 1000
const DEFAULT_PRESENCE_TTL_MS = 18 * 1000
const DEFAULT_SSE_HEARTBEAT_MS = 15 * 1000
const DEFAULT_SHARED_POLL_MS = 800
const DEFAULT_SHARED_SNAPSHOT_EVERY = 250
const DEFAULT_FEED_LIMIT = 1500
const DEFAULT_FEED_DELIVERY = 1000
const DEFAULT_REDIS_PREFIX = 'minesweeper:teaching:'

function text(value) {
  return String(value ?? '').trim()
}

function readBoolean(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  return ['1', 'true', 'yes', 'on'].includes(text(value).toLowerCase())
}

function readNumber(value, fallback, { min = 0 } = {}) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < min) return fallback
  return parsed
}

function readEmails(value) {
  return text(value)
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
}

export function loadConfig(env = process.env) {
  const port = Number(env.PORT) || DEFAULT_PORT
  const host = text(env.HOST) || DEFAULT_HOST
  const sessionSecret = text(env.SESSION_SECRET)
  const ttlHours = Number(env.SESSION_TTL_HOURS) || DEFAULT_TTL_HOURS
  const secure = readBoolean(env.COOKIE_SECURE, false)
  // Global switch: when disabled nobody logs in and every visitor acts as a guest.
  const authEnabled = readBoolean(env.AUTH_ENABLED, true)
  const stateFile =
    text(env.WORLD_STATE_FILE) || path.resolve(PROJECT_ROOT, 'data', 'world-state.json')
  // Local file storage always stays available; Redis is optional and, when
  // configured, becomes the authoritative shared store (see shared-world.js).
  const redisUrl = text(env.REDIS_URL)

  return {
    port,
    host,
    publicRoot: path.resolve(PROJECT_ROOT, 'public'),
    stateFile,
    authEnabled,
    adminEmails: readEmails(env.ADMIN_EMAILS),
    email: {
      // Until an SMTP provider is wired up the code is logged and returned to
      // the browser so registration can be tested end to end.
      devMode: readBoolean(env.EMAIL_DEV_MODE, true),
    },
    session: {
      // An unconfigured deployment can still serve the public map, but sessions
      // will not survive a restart because the key is generated per process.
      secret: sessionSecret || randomBytes(32).toString('hex'),
      secretConfigured: Boolean(sessionSecret),
      ttlHours,
      secure,
    },
    presence: {
      // Clients renew every renewMs; an owner that misses ttlMs is freed.
      renewMs: readNumber(env.PRESENCE_RENEW_MS, DEFAULT_PRESENCE_RENEW_MS, { min: 1000 }),
      ttlMs: readNumber(env.PRESENCE_TTL_MS, DEFAULT_PRESENCE_TTL_MS, { min: 1000 }),
    },
    shared: {
      redisUrl,
      redisConfigured: Boolean(redisUrl),
      prefix: text(env.REDIS_PREFIX) || DEFAULT_REDIS_PREFIX,
      pollMs: readNumber(env.SHARED_POLL_MS, DEFAULT_SHARED_POLL_MS, { min: 100 }),
      snapshotEvery: Math.max(
        1,
        Math.floor(readNumber(env.SHARED_SNAPSHOT_EVERY, DEFAULT_SHARED_SNAPSHOT_EVERY, { min: 1 })),
      ),
      eventRetention: 600,
      instanceId: text(env.INSTANCE_ID) || `${host}:${port}:${process.pid}`,
    },
    realtime: {
      heartbeatMs: readNumber(env.SSE_HEARTBEAT_MS, DEFAULT_SSE_HEARTBEAT_MS, { min: 1000 }),
      feedLimit: DEFAULT_FEED_LIMIT,
      feedDelivery: DEFAULT_FEED_DELIVERY,
    },
  }
}

export function publicConfig(config) {
  return {
    authEnabled: config.authEnabled,
    adminConfigured: config.adminEmails.length > 0,
    emailDevMode: config.email.devMode,
    sessionSecure: config.session.secure,
    sharedRedis: Boolean(config.shared && config.shared.redisConfigured),
    presenceRenewMs: config.presence ? config.presence.renewMs : 0,
    heartbeatMs: config.realtime ? config.realtime.heartbeatMs : 0,
  }
}

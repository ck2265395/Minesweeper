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

function text(value) {
  return String(value ?? '').trim()
}

function readBoolean(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  return ['1', 'true', 'yes', 'on'].includes(text(value).toLowerCase())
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
  }
}

export function publicConfig(config) {
  return {
    authEnabled: config.authEnabled,
    adminConfigured: config.adminEmails.length > 0,
    emailDevMode: config.email.devMode,
    sessionSecure: config.session.secure,
  }
}

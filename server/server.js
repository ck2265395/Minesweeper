// Process entry point. Loads configuration from the environment, opens the
// versioned world state file (or the shared Redis store), and starts the HTTP
// server with its realtime event hub.

import { createServer } from 'node:http'
import path from 'node:path'
import { loadConfig } from './config.js'
import { createSessionManager } from './session.js'
import { createEmailAuth } from './email-auth.js'
import { createStateStore } from './world-state.js'
import { createRegionLoader } from './region-data.js'
import { createGameService } from './game-service.js'
import { createPresenceService } from './presence.js'
import { createSharedWorld } from './shared-world.js'
import { createRealtimeHub } from './realtime.js'
import { createApp } from './app.js'

const config = loadConfig()
const store = createStateStore({ filePath: config.stateFile })
await store.load()

const session = createSessionManager({
  secret: config.session.secret,
  ttlHours: config.session.ttlHours,
  secure: config.session.secure,
})
const emailAuth = createEmailAuth({
  store,
  devMode: config.email.devMode,
})
const regionLoader = createRegionLoader({
  regionsDir: path.join(config.publicRoot, 'data', 'regions'),
})
const presence = createPresenceService({ ttlMs: config.presence.ttlMs })
const gameService = createGameService({
  store,
  regionLoader,
  adminEmails: new Set(config.adminEmails),
  presence,
})

const realtime = createRealtimeHub({
  heartbeatMs: config.realtime.heartbeatMs,
  buildSnapshot: () => ({
    version: Number(store.state.seq) || 0,
    at: Date.now(),
    world: gameService.getWorld(null),
    leaderboard: gameService.getLeaderboard(null),
    online: gameService.listOnline(null),
    feed: gameService.getFeed(config.realtime.feedDelivery),
  }),
})

const shared = createSharedWorld({
  store,
  redisUrl: config.shared.redisUrl,
  prefix: config.shared.prefix,
  instanceId: config.shared.instanceId,
  snapshotEvery: config.shared.snapshotEvery,
  eventRetention: config.shared.eventRetention,
  pollMs: config.shared.pollMs,
  onRemoteEvent: (event) => {
    realtime.broadcast('delta', event)
  },
})

try {
  await shared.bootstrap()
  shared.start()
} catch (error) {
  console.error(`[shared] Redis unavailable, falling back to the local file: ${error.message}`)
}

const app = createApp({ config, session, emailAuth, store, gameService, presence, shared, realtime })

const server = createServer(app)

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${config.port} is already in use. Set PORT to another value and retry.`)
    process.exit(1)
  }
  throw error
})

server.listen(config.port, config.host, () => {
  console.log('')
  console.log('  扫雷世界 · 共享世界')
  console.log(`  浏览器地址: http://localhost:${config.port}/`)
  const authLabel = !config.authEnabled
    ? '已关闭（游客模式）'
    : config.email.devMode
      ? '邮箱验证码登录（开发模式，验证码输出到控制台）'
      : '邮箱验证码登录'
  console.log(`  账号体系:   ${authLabel}`)
  if (config.authEnabled && config.adminEmails.length === 0) {
    console.log('  管理员:     未配置（设置 ADMIN_EMAILS 后可重置区域）')
  }
  console.log(`  状态文件:   ${config.stateFile}`)
  console.log(
    `  共享存储:   ${shared.enabled ? `Redis ${config.shared.redisUrl}` : '本地文件模式'}`,
  )
  console.log(
    `  在线续约:   ${config.presence.renewMs}ms / 回收 ${config.presence.ttlMs}ms`,
  )
  console.log('  停止服务: Ctrl+C')
  console.log('')
})

// Presence drives the online board; broadcasting here keeps every client in
// sync without making each heartbeat fan out a message.
const presenceTimer = setInterval(() => {
  presence.prune()
  if (realtime.size === 0) return
  realtime.broadcast('presence', {
    at: Date.now(),
    version: Number(store.state.seq) || 0,
    online: gameService.listOnline(null),
    leaderboard: gameService.getLeaderboard(null),
  })
}, config.presence.renewMs)
if (typeof presenceTimer.unref === 'function') presenceTimer.unref()

async function shutdown() {
  clearInterval(presenceTimer)
  realtime.closeAll()
  shared.stop()
  await store.flush()
  server.close(() => process.exit(0))
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

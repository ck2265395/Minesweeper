// Process entry point. Loads configuration from the environment, opens the
// versioned world state file, and starts the HTTP server.

import { createServer } from 'node:http'
import path from 'node:path'
import { loadConfig } from './config.js'
import { createSessionManager } from './session.js'
import { createFeishuClient } from './feishu.js'
import { createStateStore } from './world-state.js'
import { createRegionLoader } from './region-data.js'
import { createGameService } from './game-service.js'
import { createApp } from './app.js'

const config = loadConfig()
const store = createStateStore({ filePath: config.stateFile })
const session = createSessionManager({
  secret: config.session.secret,
  ttlHours: config.session.ttlHours,
  secure: config.session.secure,
})
const feishu = createFeishuClient({ config })
const regionLoader = createRegionLoader({
  regionsDir: path.join(config.publicRoot, 'data', 'regions'),
})
const gameService = createGameService({
  store,
  regionLoader,
  adminId: config.feishu.adminId,
})
const app = createApp({ config, session, feishu, store, gameService })

await store.load()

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
    : config.feishu.configured
      ? '已配置'
      : '未配置（仅可浏览）'
  console.log(`  飞书 OAuth: ${authLabel}`)
  console.log(`  状态文件:   ${config.stateFile}`)
  console.log('  停止服务: Ctrl+C')
  console.log('')
})

async function shutdown() {
  await store.flush()
  server.close(() => process.exit(0))
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

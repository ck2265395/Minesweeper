// Combines the JSON API with the static file server so both can be tested by
// wiring createApp() into node:http without opening a real port.

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createApiRouter } from './api.js'

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
}

function resolveFilePath(publicRoot, requestUrl) {
  const pathname = decodeURIComponent(new URL(requestUrl || '/', 'http://localhost').pathname)
  const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  const filePath = path.resolve(publicRoot, relativePath)
  if (filePath !== publicRoot && !filePath.startsWith(`${publicRoot}${path.sep}`)) return null
  return filePath
}

export function createApp({
  config,
  session,
  emailAuth,
  store,
  gameService,
  presence = null,
  shared = null,
  realtime = null,
  logger = console,
}) {
  const api = createApiRouter({
    config,
    session,
    emailAuth,
    store,
    gameService,
    presence,
    shared,
    realtime,
    logger,
  })

  return async function handleRequest(request, response) {
    if ((request.url || '').startsWith('/api/')) {
      await api.handle(request, response)
      return
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' })
      response.end('Method Not Allowed')
      return
    }

    const filePath = resolveFilePath(config.publicRoot, request.url)
    if (!filePath) {
      response.writeHead(400)
      response.end('Bad Request')
      return
    }

    try {
      const content = await readFile(filePath)
      const contentType =
        MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream'
      response.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      response.end(request.method === 'HEAD' ? undefined : content)
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'EISDIR') {
        response.writeHead(404)
        response.end('Not Found')
        return
      }
      logger.error(error)
      response.writeHead(500)
      response.end('Internal Server Error')
    }
  }
}

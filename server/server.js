import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_ROOT = path.resolve(CURRENT_DIR, '..', 'public')
const PORT = Number(process.env.PORT) || 7788
const HOST = process.env.HOST || '127.0.0.1'

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

function resolveFilePath(requestUrl) {
  const pathname = decodeURIComponent(new URL(requestUrl, 'http://localhost').pathname)
  const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  const filePath = path.resolve(PUBLIC_ROOT, relativePath)
  if (filePath !== PUBLIC_ROOT && !filePath.startsWith(`${PUBLIC_ROOT}${path.sep}`)) {
    return null
  }
  return filePath
}

const server = createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' })
    response.end('Method Not Allowed')
    return
  }

  const filePath = resolveFilePath(request.url || '/')
  if (!filePath) {
    response.writeHead(400)
    response.end('Bad Request')
    return
  }

  try {
    const content = await readFile(filePath)
    const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream'
    response.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
    })
    response.end(request.method === 'HEAD' ? undefined : content)
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') {
      response.writeHead(404)
      response.end('Not Found')
      return
    }
    console.error(error)
    response.writeHead(500)
    response.end('Internal Server Error')
  }
})

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Set PORT to another value and retry.`)
    process.exit(1)
  }
  throw error
})

server.listen(PORT, HOST, () => {
  console.log('')
  console.log('  扫雷世界 · 教学棋盘')
  console.log(`  浏览器地址: http://localhost:${PORT}/`)
  console.log('  停止服务: Ctrl+C')
  console.log('')
})

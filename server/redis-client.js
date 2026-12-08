// Minimal RESP2 client for the shared-world store. It intentionally supports
// only the handful of commands the project needs (GET/SET/DEL/INCR/RPUSH/
// LRANGE/LTRIM/LLEN/PING), so the game keeps its zero-dependency promise.

import net from 'node:net'

const CONNECT_TIMEOUT_MS = 3000
const COMMAND_TIMEOUT_MS = 3000

function encodeCommand(args) {
  const parts = [`*${args.length}\r\n`]
  for (const arg of args) {
    const value = String(arg)
    parts.push(`$${Buffer.byteLength(value)}\r\n${value}\r\n`)
  }
  return parts.join('')
}

function parseRedisUrl(url) {
  const parsed = new URL(url)
  return {
    host: parsed.hostname || '127.0.0.1',
    port: Number(parsed.port) || 6379,
    username: decodeURIComponent(parsed.username || ''),
    password: decodeURIComponent(parsed.password || ''),
    db: parsed.pathname && parsed.pathname.length > 1 ? Number(parsed.pathname.slice(1)) : 0,
  }
}

function createParser(onReply, onError) {
  let buffer = Buffer.alloc(0)

  function readLine(offset) {
    const end = buffer.indexOf('\r\n', offset)
    if (end === -1) return null
    return { line: buffer.subarray(offset, end).toString('utf8'), next: end + 2 }
  }

  function parseValue(offset) {
    if (offset >= buffer.length) return null
    const marker = String.fromCharCode(buffer[offset])
    const lineInfo = readLine(offset + 1)
    if (!lineInfo) return null
    const { line, next } = lineInfo
    switch (marker) {
      case '+':
        return { value: line, next }
      case '-':
        return { value: new Error(line), next }
      case ':':
        return { value: Number(line), next }
      case '$': {
        const length = Number(line)
        if (length === -1) return { value: null, next }
        if (next + length + 2 > buffer.length) return null
        const value = buffer.subarray(next, next + length).toString('utf8')
        return { value, next: next + length + 2 }
      }
      case '*': {
        const count = Number(line)
        if (count === -1) return { value: null, next }
        const items = []
        let cursor = next
        for (let index = 0; index < count; index += 1) {
          const item = parseValue(cursor)
          if (!item) return null
          items.push(item.value)
          cursor = item.next
        }
        return { value: items, next: cursor }
      }
      default:
        return { value: new Error(`unexpected RESP reply: ${marker}`), next }
    }
  }

  return {
    push(chunk) {
      buffer = Buffer.concat([buffer, chunk])
      while (buffer.length > 0) {
        const parsed = parseValue(0)
        if (!parsed) break
        buffer = buffer.subarray(parsed.next)
        if (parsed.value instanceof Error) onError(parsed.value)
        else onReply(parsed.value)
      }
    },
    reset() {
      buffer = Buffer.alloc(0)
    },
  }
}

export function createRedisClient({ url, logger = console } = {}) {
  const target = parseRedisUrl(url)
  let socket = null
  let connecting = null
  let closed = false
  const queue = []
  const pending = []

  function flushQueue() {
    while (queue.length > 0) {
      const item = queue.shift()
      send(...item.args).then(item.resolve, item.reject)
    }
  }

  function settlePending(error) {
    while (pending.length > 0) {
      const item = pending.shift()
      clearTimeout(item.timer)
      item.reject(error)
    }
  }

  function attach(sock) {
    const parser = createParser(
      (value) => {
        const item = pending.shift()
        if (!item) return
        clearTimeout(item.timer)
        item.resolve(value)
      },
      (error) => {
        const item = pending.shift()
        if (!item) return
        clearTimeout(item.timer)
        item.reject(error)
      },
    )
    sock.setNoDelay(true)
    sock.on('data', (chunk) => parser.push(chunk))
    sock.on('error', (error) => {
      if (!closed) logger.warn(`[redis] ${error.message}`)
    })
    sock.on('close', () => {
      socket = null
      parser.reset()
      settlePending(new Error('redis connection closed'))
      if (!closed) connecting = null
    })
  }

  function connect() {
    if (socket) return Promise.resolve()
    if (connecting) return connecting
    connecting = new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: target.host, port: target.port })
      const timer = setTimeout(() => {
        sock.destroy()
        reject(new Error('redis connect timeout'))
      }, CONNECT_TIMEOUT_MS)
      sock.once('connect', async () => {
        clearTimeout(timer)
        socket = sock
        attach(sock)
        try {
          if (target.password) {
            if (target.username) await rawSend('AUTH', target.username, target.password)
            else await rawSend('AUTH', target.password)
          }
          if (target.db) await rawSend('SELECT', target.db)
          connecting = null
          resolve()
          flushQueue()
        } catch (error) {
          connecting = null
          reject(error)
        }
      })
      sock.once('error', (error) => {
        clearTimeout(timer)
        connecting = null
        reject(error)
      })
    })
    return connecting
  }

  function rawSend(...args) {
    return new Promise((resolve, reject) => {
      if (!socket) {
        reject(new Error('redis not connected'))
        return
      }
      const timer = setTimeout(() => {
        const index = pending.findIndex((item) => item.timer === timer)
        if (index >= 0) pending.splice(index, 1)
        reject(new Error('redis command timeout'))
      }, COMMAND_TIMEOUT_MS)
      pending.push({ resolve, reject, timer })
      socket.write(encodeCommand(args))
    })
  }

  async function send(...args) {
    if (!socket) {
      try {
        await connect()
      } catch (error) {
        closed = false
        throw error
      }
    }
    return rawSend(...args)
  }

  async function ping() {
    try {
      return (await send('PING')) === 'PONG'
    } catch (error) {
      return false
    }
  }

  function close() {
    closed = true
    if (socket) socket.destroy()
    socket = null
  }

  return { send, ping, close, connect }
}

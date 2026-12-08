// Server-Sent Events hub. Each browser gets a full snapshot on connect and
// only deltas afterwards; the snapshot builder is injected so this module does
// not need to know how the game world is structured.

export function createRealtimeHub({
  buildSnapshot,
  heartbeatMs = 15000,
  logger = console,
  now = () => Date.now(),
} = {}) {
  const clients = new Set()
  let heartbeatTimer = null

  function write(response, event, data) {
    try {
      response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      return true
    } catch (error) {
      logger.warn(`[realtime] write failed: ${error.message}`)
      return false
    }
  }

  function send(response, event, data) {
    if (!response || response.writableEnded) return false
    return write(response, event, data)
  }

  function broadcast(event, data) {
    let sent = 0
    for (const client of clients) {
      if (client.response.writableEnded) {
        clients.delete(client)
        continue
      }
      if (write(client.response, event, data)) sent += 1
    }
    return sent
  }

  function startHeartbeat() {
    if (heartbeatTimer) return
    heartbeatTimer = setInterval(() => {
      broadcast('heartbeat', { at: now() })
    }, heartbeatMs)
    if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref()
  }

  function attach(request, response, meta = {}) {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    if (typeof response.flushHeaders === 'function') response.flushHeaders()
    response.write('retry: 3000\n\n')
    const client = {
      id: `${now()}:${Math.random().toString(36).slice(2)}`,
      openId: meta.openId || '',
      response,
      connectedAt: now(),
    }
    clients.add(client)
    startHeartbeat()

    try {
      const snapshot = buildSnapshot()
      write(response, 'snapshot', snapshot)
    } catch (error) {
      logger.error('[realtime] snapshot failed', error)
    }

    const cleanup = () => {
      clients.delete(client)
    }
    request.on('close', cleanup)
    request.on('aborted', cleanup)
    response.on('close', cleanup)
    return client
  }

  function closeAll() {
    if (heartbeatTimer) clearInterval(heartbeatTimer)
    heartbeatTimer = null
    for (const client of clients) {
      try {
        client.response.end()
      } catch (error) {
        // socket already gone
      }
    }
    clients.clear()
  }

  return {
    attach,
    send,
    broadcast,
    closeAll,
    get size() {
      return clients.size
    },
  }
}

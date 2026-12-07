// Esri World Imagery tiles. Only tiles inside the current viewport are fetched,
// kept in a small LRU cache, and shared by the country and region views.

const TILE_SIZE = 256
const MAX_TILES = 220
const RETRY_MS = 30000
const TILE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
const MAX_ZOOM = 8

const cache = new Map()
const listeners = new Set()
let notifyFrame = 0
let lastStats = { ready: 0, loading: 0, failed: 0 }

function tileKey(z, x, y) {
  return `${z}/${x}/${y}`
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function notify() {
  if (notifyFrame) return
  notifyFrame = window.requestAnimationFrame(() => {
    notifyFrame = 0
    for (const listener of listeners) listener()
  })
}

function prune() {
  if (cache.size <= MAX_TILES) return
  for (const [key, record] of cache) {
    if (cache.size <= MAX_TILES) break
    if (record.status === 'loading') continue
    cache.delete(key)
  }
}

function requestTile(z, x, y) {
  const key = tileKey(z, x, y)
  const existing = cache.get(key)
  if (existing) {
    if (existing.status === 'ready') return existing.image
    if (existing.status === 'loading') return null
    if (Date.now() - existing.at < RETRY_MS) return null
    cache.delete(key)
  }

  const record = { status: 'loading', image: null, at: Date.now() }
  cache.set(key, record)
  const image = new Image()
  image.decoding = 'async'
  image.crossOrigin = 'anonymous'
  image.onload = () => {
    record.status = 'ready'
    record.image = image
    record.at = Date.now()
    cache.delete(key)
    cache.set(key, record)
    prune()
    notify()
  }
  image.onerror = () => {
    record.status = 'failed'
    record.at = Date.now()
  }
  image.src = TILE_URL.replace('{z}', z).replace('{y}', y).replace('{x}', x)
  return null
}

function countStats() {
  let ready = 0
  let loading = 0
  let failed = 0
  for (const record of cache.values()) {
    if (record.status === 'ready') ready += 1
    else if (record.status === 'loading') loading += 1
    else failed += 1
  }
  return { ready, loading, failed }
}

function zoomFor(worldWidthPx) {
  if (!(worldWidthPx > 0)) return 0
  return clamp(Math.round(Math.log2(worldWidthPx / TILE_SIZE)), 0, MAX_ZOOM)
}

function tileRange(n, width, height, toWorldX, toWorldY) {
  const xs = [toWorldX(0), toWorldX(width)]
  const ys = [toWorldY(0), toWorldY(height)]
  const minX = Math.min(xs[0], xs[1])
  const maxX = Math.max(xs[0], xs[1])
  const minY = Math.min(ys[0], ys[1])
  const maxY = Math.max(ys[0], ys[1])
  return {
    x0: clamp(Math.floor(minX * n), 0, n - 1),
    x1: clamp(Math.floor(maxX * n), 0, n - 1),
    y0: clamp(Math.floor(minY * n), 0, n - 1),
    y1: clamp(Math.floor(maxY * n), 0, n - 1),
    visible:
      maxX > 0 && minX < 1 && maxY > 0 && minY < 1 && minX < maxX && minY < maxY,
  }
}

// rectFor returns { left, top, width, height } in screen pixels for one tile.
function drawTiles(context, z, range, rectFor) {
  if (!range.visible) return
  const n = 2 ** z
  let ready = 0
  let loading = 0
  let failed = 0
  for (let x = range.x0; x <= range.x1; x += 1) {
    for (let y = range.y0; y <= range.y1; y += 1) {
      const rect = rectFor(x, y, n)
      const image = requestTile(z, x, y)
      if (image) {
        ready += 1
        context.drawImage(image, rect.left, rect.top, rect.width + 0.6, rect.height + 0.6)
        continue
      }
      const record = cache.get(tileKey(z, x, y))
      if (record && record.status === 'failed') failed += 1
      else loading += 1
    }
  }
  const totals = countStats()
  lastStats = { ready, loading, failed, cached: totals.ready }
}
// Country view uses a Web Mercator camera: scale is pixels per radian.
export function drawMercatorImagery(context, view) {
  const worldWidthPx = view.scale * Math.PI * 2
  if (!(worldWidthPx > 8)) return
  const z = zoomFor(worldWidthPx)
  const n = 2 ** z
  const toWorldX = (screenX) => 0.5 + (screenX - view.cx) / worldWidthPx
  const toWorldY = (screenY) => 0.5 + (screenY - view.cy) / worldWidthPx
  const range = tileRange(n, view.width, view.height, toWorldX, toWorldY)
  const size = worldWidthPx / n
  drawTiles(context, z, range, (x, y) => ({
    left: view.cx + (x / n - 0.5) * worldWidthPx,
    top: view.cy + (y / n - 0.5) * worldWidthPx,
    width: size,
    height: size,
  }))
}

// Region view uses the shared-cell camera; a cell is cellSize px and covers
// cellLng degrees of longitude plus cellSizeMercator degrees of mercator Y.
export function drawGridImagery(context, view) {
  const grid = view.grid
  if (!grid || !(view.cellSize > 0)) return
  const pxPerDegree = view.cellSize / grid.cellLng
  const worldWidthPx = pxPerDegree * 360
  if (!(worldWidthPx > 8)) return
  const z = zoomFor(worldWidthPx)
  const n = 2 ** z
  const DEG = Math.PI / 180
  const topMerc = Math.log(Math.tan(Math.PI / 4 + (grid.originLat * DEG) / 2)) / DEG
  const toWorldX = (screenX) =>
    (grid.originLng + ((screenX - view.offsetX) / view.cellSize) * grid.cellLng + 180) / 360
  const toWorldY = (screenY) => {
    const merc =
      topMerc - ((screenY - view.offsetY) / view.cellSize) * grid.cellSizeMercator
    return (1 - merc / 180) / 2
  }
  const range = tileRange(n, view.width, view.height, toWorldX, toWorldY)
  const tileWidth = (360 / n / grid.cellLng) * view.cellSize
  const tileHeight = (360 / n / grid.cellSizeMercator) * view.cellSize
  drawTiles(context, z, range, (x, y) => ({
    left: view.offsetX + ((x / n) * 360 - 180 - grid.originLng) / grid.cellLng * view.cellSize,
    top: view.offsetY + ((topMerc - (180 - (360 * y) / n)) / grid.cellSizeMercator) * view.cellSize,
    width: tileWidth,
    height: tileHeight,
  }))
}

export function onTilesChanged(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getTileStatus() {
  return lastStats
}

export function resetTileStatus() {
  lastStats = { ready: 0, loading: 0, failed: 0 }
}

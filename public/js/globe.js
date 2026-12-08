// Orthographic globe overview: rotates, hides the back hemisphere, and hit-tests pins.
// Surface colour comes from an equirectangular day texture plus a night-lights
// texture, sampled per screen pixel through the same orthographic projection.
// Natural Earth outlines are only used for political borders and fallbacks.

const DEG = Math.PI / 180
const HORIZON = 0.02
const SENSITIVITY = 0.0055
const MIN_ZOOM = 0.7
const MAX_ZOOM = 2.2
const PIN_RADIUS = 18
const INITIAL_LONGITUDE = 104
const INITIAL_LATITUDE = 32
const FLAG_DIR = 'data/flags/'
const TEXTURE_DIR = 'data/textures/'
const BUFFER_LIMIT = 720

const LIGHT_MODE = Object.freeze({ DAY: 'day', NIGHT: 'night', AUTO: 'auto' })

const PALETTE = Object.freeze({
  spaceTop: '#0b1424',
  spaceBottom: '#03050a',
  globeEdge: 'rgba(116, 174, 255, 0.45)',
  oceanInner: '#ffffff',
  oceanOuter: '#c9dcf1',
  land: '#dfe9f4',
  landStroke: 'rgba(210, 230, 255, 0.34)',
  pin: '#4b8edd',
  pinPlayable: '#5aa7ff',
  pinLabel: '#0b1526',
  shadow: 'rgba(0, 0, 0, 0.55)',
})

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function smoothstep(edge0, edge1, value) {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

function projectToSphere(lng, lat) {
  const phi = lat * DEG
  const lambda = lng * DEG
  const cosPhi = Math.cos(phi)
  return {
    x: cosPhi * Math.sin(lambda),
    y: Math.sin(phi),
    z: cosPhi * Math.cos(lambda),
  }
}

function transformPoint(point, lambda, phi) {
  const cosLambda = Math.cos(lambda)
  const sinLambda = Math.sin(lambda)
  const x1 = point.x * cosLambda + point.z * sinLambda
  const z1 = -point.x * sinLambda + point.z * cosLambda
  const cosPhi = Math.cos(phi)
  const sinPhi = Math.sin(phi)
  const y2 = point.y * cosPhi - z1 * sinPhi
  const z2 = point.y * sinPhi + z1 * cosPhi
  return { x: x1, y: y2, z: z2 }
}

// start/end are projected points: nx/ny are unit-sphere coordinates, x/y are
// screen pixels. Interpolate on the unit sphere, never on screen pixels.
function interpolateHorizon(start, end) {
  const span = end.z - start.z
  const t = span === 0 ? 0.5 : (HORIZON - start.z) / span
  const x = start.nx + t * (end.nx - start.nx)
  const y = start.ny + t * (end.ny - start.ny)
  const length = Math.hypot(x, y) || 1
  return { x: x / length, y: y / length, z: HORIZON }
}

// Approximate subsolar point so the terminator follows real geography.
function subsolarPoint(date) {
  const utcHours = date.getUTCHours() + date.getUTCMinutes() / 60
  let lng = 180 - utcHours * 15
  if (lng > 180) lng -= 360
  if (lng < -180) lng += 360
  const start = Date.UTC(date.getUTCFullYear(), 0, 1)
  const dayOfYear = (date.getTime() - start) / 86400000
  const lat = -23.44 * Math.cos((2 * Math.PI * (dayOfYear + 10)) / 365.24)
  return { lng, lat }
}

function readTexture(image) {
  const source = document.createElement('canvas')
  source.width = image.naturalWidth
  source.height = image.naturalHeight
  const sourceContext = source.getContext('2d', { willReadFrequently: true })
  sourceContext.drawImage(image, 0, 0)
  return {
    data: sourceContext.getImageData(0, 0, source.width, source.height).data,
    width: source.width,
    height: source.height,
  }
}

export function createGlobe(canvas, options = {}) {
  const context = canvas.getContext('2d')
  const onFlagLoad = typeof options.onFlagLoad === 'function' ? options.onFlagLoad : null
  const onTextureChange =
    typeof options.onTextureChange === 'function' ? options.onTextureChange : null
  const flagCache = new Map()
  const avatarCache = new Map()
  const textures = { day: null, night: null, dayFailed: false, nightFailed: false }
  const sphereCanvas = document.createElement('canvas')
  const sphereContext = sphereCanvas.getContext('2d')
  let sphereImage = null
  let flagTimer = 0
  let countries = []
  let outlines = {}
  let lambda = -INITIAL_LONGITUDE * DEG
  let phi = INITIAL_LATITUDE * DEG
  let zoom = 1
  let lightMode = LIGHT_MODE.NIGHT
  let metric = { width: 0, height: 0, cx: 0, cy: 0, radius: 0, dpr: 1 }
  let pins = []
  let conquestPins = []
  let lastHover = null

  function loadTexture(name, file) {
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => {
      try {
        textures[name] = readTexture(image)
      } catch (error) {
        textures[name] = null
        textures[`${name}Failed`] = true
      }
      if (onTextureChange) onTextureChange(getTextureState())
    }
    image.onerror = () => {
      textures[`${name}Failed`] = true
      if (onTextureChange) onTextureChange(getTextureState())
    }
    image.src = `${TEXTURE_DIR}${file}`
  }

  loadTexture('day', 'day.jpg')
  loadTexture('night', 'night.png')

  function getTextureState() {
    return {
      day: textures.day ? 'ready' : textures.dayFailed ? 'failed' : 'loading',
      night: textures.night ? 'ready' : textures.nightFailed ? 'failed' : 'loading',
    }
  }

  function textureReady() {
    return Boolean(textures.day)
  }

  function measure() {
    const parent = canvas.parentElement
    const parentWidth = parent ? parent.clientWidth : 0
    const parentHeight = parent ? parent.clientHeight : 0
    const width = parentWidth || canvas.clientWidth || Math.round(window.innerWidth * 0.72)
    const height = parentHeight || canvas.clientHeight || Math.round(window.innerHeight * 0.72)
    if (!width || !height) return false
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
    }
    context.setTransform(dpr, 0, 0, dpr, 0, 0)
    metric = {
      width,
      height,
      cx: width / 2,
      cy: height / 2,
      radius: Math.min(width, height) * 0.42 * zoom,
      dpr,
    }
    return true
  }

  function project(lng, lat) {
    const point = transformPoint(projectToSphere(lng, lat), lambda, phi)
    return {
      x: metric.cx + point.x * metric.radius,
      y: metric.cy - point.y * metric.radius,
      z: point.z,
      nx: point.x,
      ny: point.y,
    }
  }

  function clipPolyline(points) {
    const segments = []
    let current = []
    let previous = null
    for (let index = 0; index < points.length; index += 1) {
      const point = points[index]
      const visible = point.z > HORIZON
      if (visible) {
        if (current.length === 0 && previous && previous.z <= HORIZON) {
          const horizon = interpolateHorizon(previous, point)
          current.push({
            x: metric.cx + horizon.x * metric.radius,
            y: metric.cy - horizon.y * metric.radius,
          })
        }
        current.push({ x: point.x, y: point.y })
      } else if (current.length > 0) {
        if (previous && previous.z > HORIZON) {
          const horizon = interpolateHorizon(previous, point)
          current.push({
            x: metric.cx + horizon.x * metric.radius,
            y: metric.cy - horizon.y * metric.radius,
          })
        }
        segments.push(current)
        current = []
      }
      previous = point
    }
    if (current.length > 0) segments.push(current)
    return segments
  }

  function traceSegments(segments, close) {
    context.beginPath()
    for (const segment of segments) {
      if (segment.length < 2) continue
      context.moveTo(segment[0].x, segment[0].y)
      for (let index = 1; index < segment.length; index += 1) {
        context.lineTo(segment[index].x, segment[index].y)
      }
      if (close) context.closePath()
    }
  }

  function drawSpace() {
    const { width, height, cx, cy, radius } = metric
    const backdrop = context.createRadialGradient(cx, cy, radius * 0.4, cx, cy, Math.max(width, height) * 0.85)
    backdrop.addColorStop(0, PALETTE.spaceTop)
    backdrop.addColorStop(1, PALETTE.spaceBottom)
    context.fillStyle = backdrop
    context.fillRect(0, 0, width, height)

    const shadow = context.createRadialGradient(
      cx + radius * 0.3,
      cy + radius * 0.4,
      radius * 0.2,
      cx,
      cy,
      radius * 1.25,
    )
    shadow.addColorStop(0, PALETTE.shadow)
    shadow.addColorStop(1, 'rgba(0, 0, 0, 0)')
    context.beginPath()
    context.arc(cx, cy, radius * 1.12, 0, Math.PI * 2)
    context.fillStyle = shadow
    context.fill()
  }

  function drawAtmosphere() {
    const { cx, cy, radius } = metric
    const glow = context.createRadialGradient(
      cx,
      cy,
      radius * 0.92,
      cx,
      cy,
      radius * 1.16,
    )
    glow.addColorStop(0, 'rgba(86, 156, 255, 0)')
    glow.addColorStop(0.45, 'rgba(86, 156, 255, 0.28)')
    glow.addColorStop(1, 'rgba(36, 90, 200, 0)')
    context.beginPath()
    context.arc(cx, cy, radius * 1.16, 0, Math.PI * 2)
    context.fillStyle = glow
    context.fill()

    context.beginPath()
    context.arc(cx, cy, radius, 0, Math.PI * 2)
    context.strokeStyle = PALETTE.globeEdge
    context.lineWidth = 1.2
    context.stroke()
  }

  // Per-pixel inverse orthographic projection: screen -> globe -> lat/lng ->
  // texture. Day and night textures share this mapping, so lights stay aligned.
  function drawTexturedSphere() {
    if (!textureReady()) return false
    const { cx, cy, radius } = metric
    const size = Math.max(64, Math.min(Math.round(radius * 2), BUFFER_LIMIT))
    if (sphereCanvas.width !== size || sphereCanvas.height !== size) {
      sphereCanvas.width = size
      sphereCanvas.height = size
      sphereImage = sphereContext.createImageData(size, size)
    }
    if (!sphereImage) sphereImage = sphereContext.createImageData(size, size)

    const pixels = sphereImage.data
    const half = size / 2
    const cosLambda = Math.cos(lambda)
    const sinLambda = Math.sin(lambda)
    const cosPhi = Math.cos(phi)
    const sinPhi = Math.sin(phi)
    const day = textures.day
    const night = textures.night
    const dayData = day ? day.data : null
    const nightData = night ? night.data : null
    const dayWidth = day ? day.width : 0
    const dayHeight = day ? day.height : 0
    const nightWidth = night ? night.width : 0
    const nightHeight = night ? night.height : 0
    const sun = subsolarPoint(new Date())
    const sunPoint = projectToSphere(sun.lng, sun.lat)
    const fixedLight =
      lightMode === LIGHT_MODE.DAY ? 1 : lightMode === LIGHT_MODE.NIGHT ? 0 : -1

    for (let py = 0; py < size; py += 1) {
      const ny = (half - (py + 0.5)) / half
      for (let px = 0; px < size; px += 1) {
        const nx = (px + 0.5 - half) / half
        const r2 = nx * nx + ny * ny
        const offset = (py * size + px) * 4
        if (r2 >= 1) {
          pixels[offset + 3] = 0
          continue
        }
        const nz = Math.sqrt(1 - r2)
        // Inverse of transformPoint: rotate phi back, then lambda back.
        const y = ny * cosPhi + nz * sinPhi
        const z1 = -ny * sinPhi + nz * cosPhi
        const x = nx * cosLambda - z1 * sinLambda
        const z = nx * sinLambda + z1 * cosLambda
        const lat = Math.asin(clamp(y, -1, 1))
        const lng = Math.atan2(x, z)

        let u = (lng / DEG + 180) / 360
        if (u >= 1) u -= 1
        if (u < 0) u += 1
        const v = clamp(90 - lat / DEG, 0, 179.999) / 180

        let dr = 12
        let dg = 22
        let db = 38
        if (dayData) {
          const tx = Math.min(dayWidth - 1, Math.floor(u * dayWidth))
          const ty = Math.min(dayHeight - 1, Math.floor(v * dayHeight))
          const index = (ty * dayWidth + tx) * 4
          dr = dayData[index]
          dg = dayData[index + 1]
          db = dayData[index + 2]
        }

        const cosSun = x * sunPoint.x + y * sunPoint.y + z * sunPoint.z
        const illumination =
          fixedLight >= 0 ? fixedLight : smoothstep(-0.16, 0.28, cosSun)
        const limb = 0.74 + 0.26 * nz
        const dayShade = (0.075 + 0.925 * illumination) * limb
        const darkAmbient = (1 - illumination) * 0.05

        let red = dr * (dayShade + darkAmbient * 0.4) + 5
        let green = dg * (dayShade + darkAmbient * 0.5) + 8
        let blue = db * (dayShade + darkAmbient * 0.8) + 16

        if (nightData) {
          const tx = Math.min(nightWidth - 1, Math.floor(u * nightWidth))
          const ty = Math.min(nightHeight - 1, Math.floor(v * nightHeight))
          const index = (ty * nightWidth + tx) * 4
          const glow = 0.28 + 1.55 * (1 - illumination)
          red += nightData[index] * glow
          green += nightData[index + 1] * glow * 0.92
          blue += nightData[index + 2] * glow * 0.8
        }

        if (fixedLight < 0 && illumination > 0.01 && illumination < 0.55) {
          const twilight = Math.sin(illumination * Math.PI) * 34
          red += twilight
          green += twilight * 0.55
          blue += twilight * 0.2
        }

        pixels[offset] = red > 255 ? 255 : red
        pixels[offset + 1] = green > 255 ? 255 : green
        pixels[offset + 2] = blue > 255 ? 255 : blue
        pixels[offset + 3] = Math.min(255, (1 - r2) * half * 3 + 40)
      }
    }

    sphereContext.putImageData(sphereImage, 0, 0)
    context.save()
    context.beginPath()
    context.arc(cx, cy, radius, 0, Math.PI * 2)
    context.clip()
    context.drawImage(sphereCanvas, cx - radius, cy - radius, radius * 2, radius * 2)
    context.restore()
    return true
  }

  function drawOceanFallback() {
    const { cx, cy, radius } = metric
    const glow = context.createRadialGradient(
      cx - radius * 0.28,
      cy - radius * 0.34,
      radius * 0.1,
      cx,
      cy,
      radius * 1.15,
    )
    glow.addColorStop(0, PALETTE.oceanInner)
    glow.addColorStop(0.62, '#dcebfa')
    glow.addColorStop(1, PALETTE.oceanOuter)
    context.beginPath()
    context.arc(cx, cy, radius, 0, Math.PI * 2)
    context.fillStyle = glow
    context.fill()
  }

  function rimAnchor(point) {
    const length = Math.hypot(point.nx, point.ny)
    if (length < 1e-6) return null
    return {
      x: metric.cx + (point.nx / length) * (metric.radius + 0.5),
      y: metric.cy - (point.ny / length) * (metric.radius + 0.5),
    }
  }

  // Fill a ring whose hidden half follows the silhouette instead of a straight
  // chord, which would otherwise cut a visible line across the globe.
  function fillRing(projected) {
    const anchors = []
    let hasVisible = false
    let last = null
    for (const point of projected) {
      if (point.z > HORIZON) {
        hasVisible = true
        last = { x: point.x, y: point.y }
      } else {
        last = rimAnchor(point) || last
      }
      if (last) anchors.push(last)
    }
    if (!hasVisible || anchors.length < 3) return
    context.beginPath()
    context.moveTo(anchors[0].x, anchors[0].y)
    for (let index = 1; index < anchors.length; index += 1) {
      context.lineTo(anchors[index].x, anchors[index].y)
    }
    context.closePath()
    context.fillStyle = PALETTE.land
    context.fill()
  }

  function drawOutlines() {
    const fill = !textureReady()
    for (const isoA2 of Object.keys(outlines)) {
      const rings = outlines[isoA2]
      rings.forEach((ring) => {
        const projected = ring.map(([lng, lat]) => project(lng, lat))
        if (fill) fillRing(projected)
        traceSegments(clipPolyline(projected), false)
        context.strokeStyle = PALETTE.landStroke
        context.lineWidth = 0.7
        context.stroke()
      })
    }
  }

  function flagFor(isoA2) {
    const code = String(isoA2 || '').toLowerCase()
    if (!/^[a-z]{2}$/.test(code)) return null
    const cached = flagCache.get(code)
    if (cached) return cached.status === 'ready' ? cached.image : null
    const record = { status: 'loading', image: null }
    flagCache.set(code, record)
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => {
      record.status = 'ready'
      record.image = image
      if (!onFlagLoad) return
      clearTimeout(flagTimer)
      flagTimer = setTimeout(onFlagLoad, 120)
    }
    image.onerror = () => {
      record.status = 'failed'
    }
    image.src = `${FLAG_DIR}${code}.png`
    return null
  }

  function drawFlag(country, x, y, depth) {
    const image = flagFor(country.isoA2)
    const width = Math.round(20 + depth * 8)
    const height = Math.round(width * 0.67)
    const left = x - width / 2
    const top = y - height - 8
    const path = () => {
      context.beginPath()
      if (context.roundRect) context.roundRect(left, top, width, height, 3)
      else context.rect(left, top, width, height)
    }
    if (image) {
      context.save()
      path()
      context.clip()
      context.drawImage(image, left, top, width, height)
      context.restore()
    } else {
      path()
      context.fillStyle = 'rgba(255, 255, 255, 0.95)'
      context.fill()
      if (country.isoA2) {
        context.font = '600 8px "PingFang SC", "Microsoft YaHei", sans-serif'
        context.textAlign = 'center'
        context.textBaseline = 'middle'
        context.fillStyle = PALETTE.pinLabel
        context.fillText(country.isoA2, x, top + height / 2)
      }
    }
    path()
    context.strokeStyle = 'rgba(255, 255, 255, 0.95)'
    context.lineWidth = 1.5
    context.stroke()
  }

  function avatarImage(url) {
    if (!url) return null
    const cached = avatarCache.get(url)
    if (cached) return cached.complete && cached.naturalWidth > 0 ? cached : null
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => {
      if (onFlagLoad) onFlagLoad()
    }
    image.src = url
    avatarCache.set(url, image)
    return null
  }

  // Each country keeps one avatar per conqueror, anchored at that player's most
  // recent conquest. Back-hemisphere anchors are skipped so the globe stays clean.
  function drawConquests(state) {
    conquestPins = []
    const items = Array.isArray(state.conquests) ? state.conquests : []
    for (const item of items) {
      if (!item || !Number.isFinite(item.lng) || !Number.isFinite(item.lat)) continue
      const point = project(item.lng, item.lat)
      if (point.z <= HORIZON + 0.02) continue
      const radius = 5 + point.z * 5
      context.beginPath()
      context.arc(point.x, point.y, radius + 2, 0, Math.PI * 2)
      context.fillStyle = 'rgba(255, 209, 102, 0.92)'
      context.fill()
      const image = avatarImage(item.avatarUrl)
      context.save()
      context.beginPath()
      context.arc(point.x, point.y, radius, 0, Math.PI * 2)
      context.closePath()
      context.clip()
      if (image) {
        context.drawImage(image, point.x - radius, point.y - radius, radius * 2, radius * 2)
      } else {
        context.fillStyle = '#2f6fb5'
        context.fillRect(point.x - radius, point.y - radius, radius * 2, radius * 2)
        context.fillStyle = 'rgba(255, 255, 255, 0.95)'
        context.font = `600 ${Math.round(radius)}px "PingFang SC", "Microsoft YaHei", sans-serif`
        context.textAlign = 'center'
        context.textBaseline = 'middle'
        context.fillText((item.name || '?').slice(0, 1).toUpperCase(), point.x, point.y)
      }
      context.restore()
      conquestPins.push({ x: point.x, y: point.y, depth: point.z, conquest: item })
    }
  }

  function drawPins(state) {
    pins = []
    const hoverIso = state.hoverIso ?? null
    const selectedIso = state.selectedIso ?? null
    for (const country of countries) {
      if (!country.center) continue
      const point = project(country.center[0], country.center[1])
      if (point.z <= HORIZON + 0.02) continue
      pins.push({ country, x: point.x, y: point.y, depth: point.z })
    }
    pins.sort((a, b) => a.depth - b.depth)

    for (const pin of pins) {
      const { country, x, y, depth } = pin
      const highlighted =
        country.isoA2 === hoverIso || country.isoA2 === selectedIso || country.isPlayable
      const radius = (2.2 + depth * 2.6) * (highlighted ? 1.6 : 1)
      context.beginPath()
      context.arc(x, y, radius + 1.5, 0, Math.PI * 2)
      context.fillStyle = 'rgba(255, 255, 255, 0.92)'
      context.fill()
      context.beginPath()
      context.arc(x, y, radius, 0, Math.PI * 2)
      context.fillStyle =
        country.isoA2 === selectedIso || country.isoA2 === hoverIso
          ? PALETTE.pin
          : country.isPlayable
            ? PALETTE.pinPlayable
            : PALETTE.pin
      context.fill()

      if (depth > 0.5 || highlighted) drawFlag(country, x, y, depth)

      if (country.isoA2 === hoverIso || country.isoA2 === selectedIso) {
        context.font = '600 12px "PingFang SC", "Microsoft YaHei", sans-serif'
        context.textAlign = 'center'
        context.textBaseline = 'middle'
        context.fillStyle = 'rgba(255, 255, 255, 0.94)'
        const label = country.zhName
        const width = context.measureText(label).width + 14
        context.beginPath()
        context.roundRect
          ? context.roundRect(x - width / 2, y + radius + 6, width, 20, 10)
          : context.rect(x - width / 2, y + radius + 6, width, 20)
        context.fill()
        context.fillStyle = PALETTE.pinLabel
        context.fillText(label, x, y + radius + 16)
      }
    }
  }

  function render(state = {}) {
    if (!measure()) return
    context.clearRect(0, 0, metric.width, metric.height)
    drawSpace()
    const textured = drawTexturedSphere()
    if (!textured) drawOceanFallback()
    drawAtmosphere()
    drawOutlines()
    drawPins(state)
    drawConquests(state)
    lastHover = state.hoverIso ?? null
  }

  function rotate(deltaLambda, deltaPhi) {
    lambda += deltaLambda
    phi = clamp(phi + deltaPhi, -80 * DEG, 80 * DEG)
    if (lambda > Math.PI) lambda -= Math.PI * 2
    if (lambda < -Math.PI) lambda += Math.PI * 2
  }

  function zoomBy(factor) {
    zoom = clamp(zoom * factor, MIN_ZOOM, MAX_ZOOM)
  }

  function reset() {
    lambda = -INITIAL_LONGITUDE * DEG
    phi = INITIAL_LATITUDE * DEG
    zoom = 1
  }

  function hitTest(clientX, clientY) {
    const rect = canvas.getBoundingClientRect()
    const x = clientX - rect.left
    const y = clientY - rect.top
    let best = null
    let bestDistance = PIN_RADIUS * PIN_RADIUS
    for (const pin of pins) {
      const distance = (pin.x - x) ** 2 + (pin.y - y) ** 2
      const tolerance = pin.country.isPlayable ? PIN_RADIUS + 8 : PIN_RADIUS
      if (distance < tolerance * tolerance && distance < bestDistance) {
        bestDistance = distance
        best = pin.country
      }
    }
    return best
  }

  function hitTestConquest(clientX, clientY) {
    const rect = canvas.getBoundingClientRect()
    const x = clientX - rect.left
    const y = clientY - rect.top
    let best = null
    let bestDistance = Infinity
    for (const pin of conquestPins) {
      const distance = (pin.x - x) ** 2 + (pin.y - y) ** 2
      const tolerance = 10 + pin.depth * 5
      if (distance < tolerance * tolerance && distance < bestDistance) {
        bestDistance = distance
        best = pin.conquest
      }
    }
    return best
  }

  return {
    setData(next) {
      countries = Array.isArray(next.countries) ? next.countries : []
      outlines = next.outlines && typeof next.outlines === 'object' ? next.outlines : {}
    },
    render,
    rotate,
    zoomBy,
    reset,
    hitTest,
    hitTestConquest,
    getSensitivity() {
      return SENSITIVITY
    },
    getHover() {
      return lastHover
    },
    getZoom() {
      return zoom
    },
    setLightMode(mode) {
      if (Object.values(LIGHT_MODE).includes(mode)) lightMode = mode
    },
    getLightMode() {
      return lightMode
    },
    getTextureState,
  }
}

// Orthographic globe overview: rotates, hides the back hemisphere, and hit-tests pins.

const DEG = Math.PI / 180
const HORIZON = 0.02
const SENSITIVITY = 0.0055
const MIN_ZOOM = 0.7
const MAX_ZOOM = 2.2
const PIN_RADIUS = 18
const INITIAL_LONGITUDE = 104
const INITIAL_LATITUDE = 32
const FLAG_DIR = 'data/flags/'

const PALETTE = Object.freeze({
  space: '#f2f6fc',
  oceanInner: '#ffffff',
  oceanOuter: '#c9dcf1',
  globeEdge: 'rgba(59, 96, 148, 0.35)',
  land: '#dfe9f4',
  landStroke: 'rgba(74, 108, 152, 0.75)',
  pin: '#2f5d92',
  pinPlayable: '#2563eb',
  pinLabel: '#101828',
  shadow: 'rgba(30, 52, 86, 0.18)',
})

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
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

export function createGlobe(canvas, options = {}) {
  const context = canvas.getContext('2d')
  const onFlagLoad = typeof options.onFlagLoad === 'function' ? options.onFlagLoad : null
  const flagCache = new Map()
  let flagTimer = 0
  let countries = []
  let outlines = {}
  let lambda = -INITIAL_LONGITUDE * DEG
  let phi = INITIAL_LATITUDE * DEG
  let zoom = 1
  let metric = { width: 0, height: 0, cx: 0, cy: 0, radius: 0, dpr: 1 }
  let pins = []
  let lastHover = null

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

  function drawOcean() {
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

    context.beginPath()
    context.arc(cx, cy, radius + 1, 0, Math.PI * 2)
    context.strokeStyle = PALETTE.globeEdge
    context.lineWidth = 1.4
    context.stroke()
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
    for (const isoA2 of Object.keys(outlines)) {
      const rings = outlines[isoA2]
      rings.forEach((ring) => {
        const projected = ring.map(([lng, lat]) => project(lng, lat))
        fillRing(projected)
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
      context.fillStyle = 'rgba(255, 255, 255, 0.9)'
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
    context.fillStyle = PALETTE.space
    context.fillRect(0, 0, metric.width, metric.height)

    const shadow = context.createRadialGradient(
      metric.cx + metric.radius * 0.3,
      metric.cy + metric.radius * 0.4,
      metric.radius * 0.2,
      metric.cx,
      metric.cy,
      metric.radius * 1.25,
    )
    shadow.addColorStop(0, PALETTE.shadow)
    shadow.addColorStop(1, 'rgba(30, 52, 86, 0)')
    context.beginPath()
    context.arc(metric.cx, metric.cy, metric.radius * 1.12, 0, Math.PI * 2)
    context.fillStyle = shadow
    context.fill()

    drawOcean()
    drawOutlines()
    drawPins(state)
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
    getSensitivity() {
      return SENSITIVITY
    },
    getHover() {
      return lastHover
    },
    getZoom() {
      return zoom
    },
  }
}

// Solar-system overview: sun, eight planets, orbits, real starfield and
// procedural planet textures. Pure canvas decoration; clicking Earth returns
// to the globe overview. No game state lives here.

const TAU = Math.PI * 2
const ORBIT_TILT = 0.38

const PLANETS = Object.freeze([
  { key: 'mercury', name: '水星', orbit: 0.19, size: 0.009, period: 7, base: 0.2, color: '#b9b1a6', band: '#8d857b' },
  { key: 'venus', name: '金星', orbit: 0.27, size: 0.013, period: 11, base: 2.4, color: '#e7c98d', band: '#c9a768' },
  { key: 'earth', name: '地球', orbit: 0.37, size: 0.014, period: 16, base: 4.1, color: '#4a86c8', band: '#2f6f4f' },
  { key: 'mars', name: '火星', orbit: 0.47, size: 0.011, period: 21, base: 5.5, color: '#c4694a', band: '#8f4632' },
  { key: 'jupiter', name: '木星', orbit: 0.61, size: 0.03, period: 32, base: 1.3, color: '#d8b48a', band: '#a9825c' },
  { key: 'saturn', name: '土星', orbit: 0.74, size: 0.026, period: 42, base: 3.6, color: '#e6d2a4', band: '#b79c6b' },
  { key: 'uranus', name: '天王星', orbit: 0.86, size: 0.018, period: 54, base: 0.8, color: '#9fd8dd', band: '#6fb6bd' },
  { key: 'neptune', name: '海王星', orbit: 0.97, size: 0.018, period: 66, base: 5.1, color: '#5b7fd6', band: '#415ca3' },
])

export function createSolar(canvas, { onEarth = () => {} } = {}) {
  const context = canvas.getContext('2d')
  let active = false
  let raf = 0
  let lastTs = 0
  let elapsed = 0
  let zoom = 1
  let panX = 0
  let panY = 0
  let width = 0
  let height = 0
  let dpr = 1
  let stars = []
  let drag = null
  const earthPoint = { x: 0, y: 0, radius: 0 }
  const textures = new Map()

  function measure() {
    const parent = canvas.parentElement
    const nextWidth = parent ? parent.clientWidth : 0
    const nextHeight = parent ? parent.clientHeight : 0
    if (!nextWidth || !nextHeight) return false
    const nextDpr = Math.min(window.devicePixelRatio || 1, 2)
    if (
      canvas.width !== Math.round(nextWidth * nextDpr) ||
      canvas.height !== Math.round(nextHeight * nextDpr)
    ) {
      canvas.width = Math.round(nextWidth * nextDpr)
      canvas.height = Math.round(nextHeight * nextDpr)
    }
    if (nextWidth !== width || nextHeight !== height || nextDpr !== dpr) {
      width = nextWidth
      height = nextHeight
      dpr = nextDpr
      stars = buildStars(width, height)
    }
    return true
  }

  // Seeded so the sky stays stable across frames instead of shimmering.
  function buildStars(w, h) {
    let seed = 20240117
    const random = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296
      return seed / 4294967296
    }
    const count = Math.round((w * h) / 3600)
    const list = []
    for (let index = 0; index < count; index += 1) {
      list.push({
        x: random() * w,
        y: random() * h,
        r: 0.4 + random() * 1.3,
        alpha: 0.25 + random() * 0.6,
      })
    }
    return list
  }

  function textureOf(planet) {
    const cached = textures.get(planet.key)
    if (cached) return cached
    const size = 96
    const sheet = document.createElement('canvas')
    sheet.width = size
    sheet.height = size
    const brush = sheet.getContext('2d')
    const radius = size / 2
    const base = brush.createRadialGradient(radius * 0.7, radius * 0.65, radius * 0.2, radius, radius, radius)
    base.addColorStop(0, planet.color)
    base.addColorStop(1, planet.band)
    brush.fillStyle = base
    brush.beginPath()
    brush.arc(radius, radius, radius, 0, TAU)
    brush.fill()
    // Horizontal bands plus a few darker spots give each world its own grain.
    brush.globalAlpha = 0.28
    brush.strokeStyle = planet.band
    for (let index = -3; index <= 3; index += 1) {
      brush.lineWidth = 2 + Math.abs(index)
      brush.beginPath()
      brush.ellipse(radius, radius + index * (radius / 4), radius * 0.92, radius * 0.18, 0, 0, TAU)
      brush.stroke()
    }
    brush.globalAlpha = 0.22
    brush.fillStyle = '#0b1220'
    for (let index = 0; index < 6; index += 1) {
      const spot = Math.abs(Math.sin(index * 12.9898) * radius)
      const offset = Math.abs(Math.cos(index * 78.233) * radius)
      brush.beginPath()
      brush.ellipse(spot, offset, radius * 0.16, radius * 0.1, index, 0, TAU)
      brush.fill()
    }
    textures.set(planet.key, sheet)
    return sheet
  }

  function systemScale() {
    return (Math.min(width, height) / 2) * 0.94
  }

  function drawSky() {
    const backdrop = context.createRadialGradient(
      width / 2,
      height / 2,
      Math.min(width, height) * 0.1,
      width / 2,
      height / 2,
      Math.max(width, height) * 0.75,
    )
    backdrop.addColorStop(0, '#0b1324')
    backdrop.addColorStop(0.55, '#070b16')
    backdrop.addColorStop(1, '#03040a')
    context.fillStyle = backdrop
    context.fillRect(0, 0, width, height)
    for (const star of stars) {
      context.globalAlpha = star.alpha
      context.fillStyle = '#dfe9ff'
      context.beginPath()
      context.arc(star.x, star.y, star.r, 0, TAU)
      context.fill()
    }
    context.globalAlpha = 1
  }

  function drawSun(cx, cy, radius) {
    const glow = context.createRadialGradient(cx, cy, radius * 0.4, cx, cy, radius * 3.4)
    glow.addColorStop(0, 'rgba(255, 214, 128, 0.55)')
    glow.addColorStop(0.4, 'rgba(255, 166, 60, 0.18)')
    glow.addColorStop(1, 'rgba(255, 140, 40, 0)')
    context.fillStyle = glow
    context.beginPath()
    context.arc(cx, cy, radius * 3.4, 0, TAU)
    context.fill()
    const core = context.createRadialGradient(cx - radius * 0.3, cy - radius * 0.3, radius * 0.2, cx, cy, radius)
    core.addColorStop(0, '#fff6d6')
    core.addColorStop(0.5, '#ffcf73')
    core.addColorStop(1, '#f08a2c')
    context.fillStyle = core
    context.beginPath()
    context.arc(cx, cy, radius, 0, TAU)
    context.fill()
  }

  function draw() {
    if (!measure()) return
    context.setTransform(dpr, 0, 0, dpr, 0, 0)
    drawSky()

    const cx = width / 2 + panX
    const cy = height / 2 + panY
    const scale = systemScale() * zoom
    const sunRadius = scale * 0.075

    context.save()
    // Orbit trails.
    context.strokeStyle = 'rgba(148, 177, 220, 0.18)'
    context.lineWidth = 1
    for (const planet of PLANETS) {
      context.beginPath()
      context.ellipse(cx, cy, scale * planet.orbit, scale * planet.orbit * ORBIT_TILT, 0, 0, TAU)
      context.stroke()
    }

    for (const planet of PLANETS) {
      const angle = planet.base + (elapsed / 1000) * (TAU / planet.period)
      const x = cx + Math.cos(angle) * scale * planet.orbit
      const y = cy + Math.sin(angle) * scale * planet.orbit * ORBIT_TILT
      const radius = Math.max(1.8, scale * planet.size)
      if (planet.key === 'earth') {
        earthPoint.x = x
        earthPoint.y = y
        earthPoint.radius = radius
      }
      // Saturn's rings: two thin ellipses drawn behind and in front.
      if (planet.key === 'saturn') {
        context.strokeStyle = 'rgba(226, 208, 166, 0.75)'
        context.lineWidth = Math.max(1, radius * 0.34)
        context.beginPath()
        context.ellipse(x, y, radius * 1.9, radius * 0.62, -0.4, 0, TAU)
        context.stroke()
      }
      const sheet = textureOf(planet)
      context.save()
      context.beginPath()
      context.arc(x, y, radius, 0, TAU)
      context.clip()
      context.drawImage(sheet, x - radius, y - radius, radius * 2, radius * 2)
      context.restore()
      context.strokeStyle = 'rgba(255, 255, 255, 0.18)'
      context.lineWidth = 1
      context.beginPath()
      context.arc(x, y, radius, 0, TAU)
      context.stroke()
    }

    drawSun(cx, cy, sunRadius)
    context.restore()
  }

  function loop(timestamp) {
    if (!active) return
    const delta = lastTs ? Math.min(80, timestamp - lastTs) : 16
    lastTs = timestamp
    elapsed += delta
    draw()
    raf = requestAnimationFrame(loop)
  }

  function start() {
    if (active) return
    active = true
    lastTs = 0
    raf = requestAnimationFrame(loop)
  }

  function stop() {
    active = false
    if (raf) cancelAnimationFrame(raf)
    raf = 0
  }

  function pointOnEarth(clientX, clientY) {
    const rect = canvas.getBoundingClientRect()
    const x = clientX - rect.left
    const y = clientY - rect.top
    const tolerance = Math.max(16, earthPoint.radius * 2.4)
    return Math.hypot(x - earthPoint.x, y - earthPoint.y) <= tolerance
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (!active) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    try {
      canvas.setPointerCapture(event.pointerId)
    } catch (error) {
      // Synthetic pointers may not support capture.
    }
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      moved: false,
    }
  })

  canvas.addEventListener('pointermove', (event) => {
    if (!active || !drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.lastX
    const dy = event.clientY - drag.lastY
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 4) {
      drag.moved = true
      canvas.classList.add('is-dragging')
    }
    if (drag.moved) {
      panX += dx
      panY += dy
    }
    drag.lastX = event.clientX
    drag.lastY = event.clientY
  })

  canvas.addEventListener('pointerup', (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return
    const gesture = drag
    drag = null
    canvas.classList.remove('is-dragging')
    try {
      canvas.releasePointerCapture(event.pointerId)
    } catch (error) {
      // Ignore release failures for synthetic pointers.
    }
    if (!gesture.moved && pointOnEarth(event.clientX, event.clientY)) onEarth()
  })

  canvas.addEventListener(
    'wheel',
    (event) => {
      if (!active) return
      event.preventDefault()
      zoom = Math.min(2.4, Math.max(0.55, zoom * Math.exp(-event.deltaY * 0.0012)))
    },
    { passive: false },
  )

  return {
    start,
    stop,
    isActive: () => active,
    draw,
  }
}

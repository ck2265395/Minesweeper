// Flat country map: satellite tiles underneath translucent province fills.
// Outline points are [lng, mercatorRadians]; centers are plain [lng, lat].

import { drawMercatorImagery } from './tiles.js'

const DEG = Math.PI / 180
const PADDING = 46

const PALETTE = Object.freeze({
  waterTop: '#102030',
  water: '#060d16',
  land: 'rgba(12, 24, 40, 0.16)',
  landStroke: 'rgba(220, 235, 255, 0.5)',
  playable: 'rgba(37, 99, 235, 0.24)',
  playableStroke: 'rgba(140, 190, 255, 0.92)',
  hover: 'rgba(96, 165, 250, 0.34)',
  selected: 'rgba(59, 130, 246, 0.44)',
  label: '#ffffff',
  labelMuted: '#dbe7f7',
  pill: 'rgba(8, 16, 28, 0.72)',
})

function mercatorRadians(lat) {
  const clamped = Math.min(85, Math.max(-85, lat))
  return Math.log(Math.tan(Math.PI / 4 + (clamped * DEG) / 2))
}

export function createCountryView(canvas) {
  const context = canvas.getContext('2d')
  let provinces = {}
  let regions = []
  let metric = { width: 0, height: 0, scale: 1, cx: 0, cy: 0, centerLng: 0, centerMerc: 0 }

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

    let minLng = Infinity
    let maxLng = -Infinity
    let minMerc = Infinity
    let maxMerc = -Infinity
    for (const rings of Object.values(provinces)) {
      for (const ring of rings) {
        for (const [lng, merc] of ring) {
          const x = lng * DEG
          if (x < minLng) minLng = x
          if (x > maxLng) maxLng = x
          const y = merc
          if (y < minMerc) minMerc = y
          if (y > maxMerc) maxMerc = y
        }
      }
    }
    if (!Number.isFinite(minLng)) return false

    const spanX = Math.max(1e-6, maxLng - minLng)
    const spanY = Math.max(1e-6, maxMerc - minMerc)
    metric = {
      width,
      height,
      scale: Math.min((width - PADDING * 2) / spanX, (height - PADDING * 2) / spanY),
      cx: width / 2,
      cy: height / 2,
      centerLng: (minLng + maxLng) / 2,
      centerMerc: (minMerc + maxMerc) / 2,
    }
    return true
  }

  function project(lng, merc) {
    return {
      x: metric.cx + (lng * DEG - metric.centerLng) * metric.scale,
      y: metric.cy - (merc - metric.centerMerc) * metric.scale,
    }
  }

  function projectPoint(lng, lat) {
    return project(lng, mercatorRadians(lat))
  }

  function traceRings(rings) {
    context.beginPath()
    for (const ring of rings) {
      if (ring.length < 3) continue
      const first = project(ring[0][0], ring[0][1])
      context.moveTo(first.x, first.y)
      for (let index = 1; index < ring.length; index += 1) {
        const point = project(ring[index][0], ring[index][1])
        context.lineTo(point.x, point.y)
      }
      context.closePath()
    }
  }

  function pointInRings(x, y, rings) {
    let inside = false
    for (const ring of rings) {
      for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
        const [lngA, latA] = ring[index]
        const [lngB, latB] = ring[previous]
        const a = project(lngA, latA)
        const b = project(lngB, latB)
        const intersects = a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x
        if (intersects) inside = !inside
      }
    }
    return inside
  }

  function shortName(name) {
    return String(name || '')
      .replace(/(维吾尔|壮族|回族)?自治区$/, '')
      .replace(/特别行政区$/, '')
      .replace(/[省市]$/, '')
  }

  function drawLabel(region, highlighted) {
    const position = projectPoint(region.center[0], region.center[1])
    const text = shortName(region.nameZh)
    context.font = `${highlighted ? '600 13px' : '500 12px'} "PingFang SC", "Microsoft YaHei", sans-serif`
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    const width = context.measureText(text).width + 12
    context.beginPath()
    if (context.roundRect) {
      context.roundRect(position.x - width / 2, position.y - 10, width, 20, 10)
    } else {
      context.rect(position.x - width / 2, position.y - 10, width, 20)
    }
    context.fillStyle = highlighted ? 'rgba(240, 247, 255, 0.95)' : PALETTE.pill
    context.fill()
    context.fillStyle = highlighted ? '#0b1526' : PALETTE.labelMuted
    context.fillText(text, position.x, position.y)
  }

  function render(state = {}) {
    if (!measure()) return
    context.clearRect(0, 0, metric.width, metric.height)
    const water = context.createLinearGradient(0, 0, 0, metric.height)
    water.addColorStop(0, PALETTE.waterTop)
    water.addColorStop(1, PALETTE.water)
    context.fillStyle = water
    context.fillRect(0, 0, metric.width, metric.height)
    drawMercatorImagery(context, metric)

    const byCode = new Map(regions.map((region) => [region.isoCode, region]))
    for (const [isoCode, rings] of Object.entries(provinces)) {
      const region = byCode.get(isoCode)
      const hovered = state.hoverCode === isoCode
      const selected = state.selectedCode === isoCode
      const playable = Boolean(region && region.playable)
      traceRings(rings)
      context.fillStyle = selected
        ? PALETTE.selected
        : hovered
          ? PALETTE.hover
          : playable
            ? PALETTE.playable
            : PALETTE.land
      context.fill()
      context.strokeStyle = playable ? PALETTE.playableStroke : PALETTE.landStroke
      context.lineWidth = playable ? 1.4 : 0.8
      context.stroke()
    }

    for (const region of regions) {
      if (region.isoCode === state.hoverCode && region.center) drawLabel(region, true)
    }
  }

  function hitTest(clientX, clientY) {
    const rect = canvas.getBoundingClientRect()
    const x = clientX - rect.left
    const y = clientY - rect.top
    for (const [isoCode, rings] of Object.entries(provinces)) {
      if (pointInRings(x, y, rings)) {
        return regions.find((region) => region.isoCode === isoCode) || null
      }
    }
    return null
  }

  return {
    setData(next) {
      provinces = next.provinces && typeof next.provinces === 'object' ? next.provinces : {}
      regions = Array.isArray(next.regions) ? next.regions : []
    },
    render,
    hitTest,
  }
}

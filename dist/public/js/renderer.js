// Canvas rendering for the board. All coordinate transforms come from the camera.

const PALETTE = Object.freeze({
  viewport: '#e9eef5',
  waterTop: '#dde6f1',
  waterBottom: '#c9d7e9',
  landEdge: 'rgba(220, 235, 255, 0.55)',
  board: '#d5deea',
  boardBorder: 'rgba(129, 148, 173, 0.4)',
  hidden: '#dfe9f6',
  hiddenTop: '#ffffff',
  hiddenShadow: 'rgba(43, 63, 92, 0.22)',
  flagWash: 'rgba(208, 82, 63, 0.16)',
  revealed: '#dce5f0',
  revealedBorder: 'rgba(120, 142, 170, 0.3)',
  exploded: '#f2d9d2',
  mine: '#39434f',
  mineExploded: '#b23a2b',
  flag: '#d0523f',
  flagEdge: '#a93d2e',
  pole: '#5c6b7e',
  accent: '#2563eb',
  wrongFlag: '#9ca7b6',
})

// Semi-transparent variants let satellite imagery show through the board.
const IMAGERY = Object.freeze({
  hidden: 'rgba(226, 236, 248, 0.32)',
  hiddenTop: 'rgba(255, 255, 255, 0.14)',
  revealed: 'rgba(222, 231, 242, 0.3)',
  revealedBorder: 'rgba(255, 255, 255, 0.25)',
  exploded: 'rgba(242, 217, 210, 0.86)',
})

const NUMBER_COLORS = Object.freeze([
  '',
  '#2f6fd0',
  '#2e8757',
  '#cf3f4e',
  '#5a5cb8',
  '#b4662c',
  '#2c8a91',
  '#3b4553',
  '#7c8796',
])

const REVEAL_DURATION_MS = 320
const EXPLOSION_DURATION_MS = 2000
const REVEAL_RIPPLE_LIMIT = 48
const AVATAR_STAMP_ALPHA = 0.3
const LANDMARK_TONE = 'rgba(199, 138, 30,'

function drawLandmarkMarker(context, left, top, box, discovered) {
  const centerX = left + box / 2
  const centerY = top + box / 2
  const radius = box * (discovered ? 0.33 : 0.19)
  context.save()
  context.strokeStyle = `${LANDMARK_TONE} ${discovered ? 0.9 : 0.5})`
  context.fillStyle = `${LANDMARK_TONE} ${discovered ? 0.22 : 0.12})`
  context.lineWidth = Math.max(1, box * 0.055)
  context.beginPath()
  context.moveTo(centerX, centerY - radius)
  context.lineTo(centerX + radius, centerY)
  context.lineTo(centerX, centerY + radius)
  context.lineTo(centerX - radius, centerY)
  context.closePath()
  context.fill()
  context.stroke()
  context.restore()
}

function clamp01(value) {
  return Math.min(1, Math.max(0, value))
}

function easeOutCubic(value) {
  return 1 - (1 - value) ** 3
}

function smoothstep(from, to, value) {
  const span = to - from
  if (span <= 0) return value >= to ? 1 : 0
  const t = clamp01((value - from) / span)
  return t * t * (3 - 2 * t)
}

function roundedRect(context, x, y, width, height, radius) {
  const safeRadius = Math.max(0, Math.min(radius, width / 2, height / 2))
  context.beginPath()
  context.moveTo(x + safeRadius, y)
  context.arcTo(x + width, y, x + width, y + height, safeRadius)
  context.arcTo(x + width, y + height, x, y + height, safeRadius)
  context.arcTo(x, y + height, x, y, safeRadius)
  context.arcTo(x, y, x + width, y, safeRadius)
  context.closePath()
}

function drawNumber(context, count, centerX, centerY, cellSize) {
  const text = String(count)
  const fontSize = Math.max(8, Math.round(cellSize * 0.54))
  context.font = `700 ${fontSize}px "Inter", "Segoe UI", sans-serif`
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.lineJoin = 'round'
  context.strokeStyle = 'rgba(255, 255, 255, 0.85)'
  context.lineWidth = Math.max(2, cellSize * 0.14)
  context.strokeText(text, centerX, centerY + cellSize * 0.02)
  context.fillStyle = NUMBER_COLORS[count] || NUMBER_COLORS[8]
  context.fillText(text, centerX, centerY + cellSize * 0.02)
}

function drawFlag(context, left, top, size, tone = PALETTE.flag, edge = PALETTE.flagEdge) {
  const centerX = left + size / 2
  const poleX = centerX + size * 0.04
  const topY = top + size * 0.14
  const bottomY = top + size * 0.82

  context.fillStyle = 'rgba(31, 45, 66, 0.14)'
  context.beginPath()
  context.ellipse(centerX, bottomY + size * 0.035, size * 0.26, size * 0.06, 0, 0, Math.PI * 2)
  context.fill()

  context.strokeStyle = PALETTE.pole
  context.lineWidth = Math.max(1.6, size * 0.06)
  context.lineCap = 'round'
  context.beginPath()
  context.moveTo(poleX, topY)
  context.lineTo(poleX, bottomY)
  context.moveTo(centerX - size * 0.18, bottomY)
  context.lineTo(centerX + size * 0.2, bottomY)
  context.stroke()

  context.beginPath()
  context.moveTo(poleX, topY)
  context.lineTo(poleX - size * 0.38, topY + size * 0.12)
  context.lineTo(poleX, topY + size * 0.25)
  context.closePath()
  context.fillStyle = tone
  context.fill()
  context.strokeStyle = edge
  context.lineWidth = Math.max(1, size * 0.025)
  context.lineJoin = 'round'
  context.stroke()
}

function drawMine(context, left, top, size, color = PALETTE.mine) {
  const centerX = left + size / 2
  const centerY = top + size / 2
  const radius = size * 0.2
  const reach = size * 0.33

  context.strokeStyle = color
  context.lineWidth = Math.max(1.3, size * 0.05)
  context.lineCap = 'round'
  context.beginPath()
  for (let index = 0; index < 8; index += 1) {
    const angle = (Math.PI / 4) * index
    const offsetX = Math.cos(angle)
    const offsetY = Math.sin(angle)
    context.moveTo(centerX + offsetX * radius * 1.05, centerY + offsetY * radius * 1.05)
    context.lineTo(centerX + offsetX * reach, centerY + offsetY * reach)
  }
  context.stroke()

  context.fillStyle = color
  context.beginPath()
  context.arc(centerX, centerY, radius, 0, Math.PI * 2)
  context.fill()

  context.fillStyle = 'rgba(255, 255, 255, 0.7)'
  context.beginPath()
  context.arc(centerX - size * 0.055, centerY - size * 0.055, size * 0.045, 0, Math.PI * 2)
  context.fill()
}

function drawWrongFlag(context, left, top, size) {
  drawFlag(context, left, top, size, PALETTE.wrongFlag, 'rgba(120, 132, 148, 0.7)')
  const markX = left + size * 0.74
  const markY = top + size * 0.24
  const arm = size * 0.075
  context.strokeStyle = PALETTE.mineExploded
  context.lineWidth = Math.max(1.4, size * 0.05)
  context.lineCap = 'round'
  context.beginPath()
  context.moveTo(markX - arm, markY - arm)
  context.lineTo(markX + arm, markY + arm)
  context.moveTo(markX + arm, markY - arm)
  context.lineTo(markX - arm, markY + arm)
  context.stroke()
}

function sampleCells(cells, limit) {
  if (cells.length <= limit) return cells.slice()
  const step = cells.length / limit
  const picked = []
  for (let index = 0; index < limit; index += 1) {
    picked.push(cells[Math.floor(index * step)])
  }
  return picked
}

export function createRenderer(canvas, camera) {
  const context = canvas.getContext('2d')
  const cache = document.createElement('canvas')
  const cacheContext = cache.getContext('2d')
  let view = { width: 0, height: 0, ratio: 1 }
  let lastSnapshot = null
  let lastOptions = {}
  let animation = null
  let frameId = 0
  const avatarCache = new Map()

  function avatarImage(url) {
    if (!url) return null
    const cached = avatarCache.get(url)
    if (cached) return cached.complete && cached.naturalWidth > 0 ? cached : null
    const image = new Image()
    image.decoding = 'async'
    image.src = url
    avatarCache.set(url, image)
    return null
  }

  // A faint operator stamp sits in the corner of every revealed cell so numbers
  // and flags keep the foreground. The server owns the cell-to-player mapping.
  function drawOperatorStamp(context, url, left, top, box) {
    if (box < 14) return
    const image = avatarImage(url)
    if (!image) return
    const radius = box * 0.2
    const centerX = left + box * 0.27
    const centerY = top + box * 0.27
    context.save()
    context.globalAlpha = AVATAR_STAMP_ALPHA
    context.beginPath()
    context.arc(centerX, centerY, radius, 0, Math.PI * 2)
    context.closePath()
    context.clip()
    context.drawImage(image, centerX - radius, centerY - radius, radius * 2, radius * 2)
    context.restore()
  }

  function ensureSize(snapshot) {
    const parent = canvas.parentElement
    const parentWidth = parent ? parent.clientWidth : 0
    const parentHeight = parent ? parent.clientHeight : 0
    const width = parentWidth || canvas.clientWidth || Math.round(window.innerWidth * 0.7)
    const height = parentHeight || canvas.clientHeight || Math.round(window.innerHeight * 0.7)
    if (!width || !height) return false

    camera.setBoard(snapshot.rows, snapshot.cols)
    camera.setViewport(width, height)

    const ratio = window.devicePixelRatio || 1
    const pixelWidth = Math.round(width * ratio)
    const pixelHeight = Math.round(height * ratio)
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth
      canvas.height = pixelHeight
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    view = { width, height, ratio }
    return true
  }

  function paint(snapshot, options) {
    const { width, height } = view
    const cellSize = camera.getCellSize()
    const offset = camera.getOffset()
    const boardWidth = cellSize * snapshot.cols
    const boardHeight = cellSize * snapshot.rows
    const gap = Math.max(1, cellSize * 0.12)
    const inset = gap / 2
    const box = cellSize - gap
    const radius = Math.max(1, box * (box >= 12 ? 0.18 : 0.12))
    const revealedRadius = Math.max(1, box * 0.1)
    const hover = options.hover
    const flagMode = Boolean(options.flagMode)
    const isLost = snapshot.status === 'lost'
    const hasMask = Boolean(snapshot.mask)
    const isTiny = cellSize < 4
    const imagery = Boolean(options.imagery) && hasMask
    const landmarkByCell = new Map()
    if (Array.isArray(snapshot.landmarks)) {
      for (const landmark of snapshot.landmarks) {
        if (landmark && Number.isInteger(landmark.cellIndex)) {
          landmarkByCell.set(landmark.cellIndex, landmark)
        }
      }
    }

    context.clearRect(0, 0, width, height)
    if (hasMask && imagery) {
      // The satellite backdrop lives on the canvas underneath.
    } else if (hasMask) {
      const backdrop = context.createLinearGradient(0, 0, 0, height)
      backdrop.addColorStop(0, PALETTE.waterTop)
      backdrop.addColorStop(1, PALETTE.waterBottom)
      context.fillStyle = backdrop
      context.fillRect(0, 0, width, height)
    } else {
      context.fillStyle = PALETTE.viewport
      context.fillRect(0, 0, width, height)
    }

    if (!hasMask) {
      context.save()
      context.shadowColor = 'rgba(30, 52, 86, 0.12)'
      context.shadowBlur = 18
      context.shadowOffsetY = 6
      roundedRect(context, offset.x, offset.y, boardWidth, boardHeight, Math.max(6, radius))
      context.fillStyle = PALETTE.board
      context.fill()
      context.restore()
    }

    for (let row = 0; row < snapshot.rows; row += 1) {
      for (let col = 0; col < snapshot.cols; col += 1) {
        const index = row * snapshot.cols + col
        if (hasMask && snapshot.mask[index] !== 1) continue
        const left = offset.x + col * cellSize + inset
        const top = offset.y + row * cellSize + inset
        const centerX = left + box / 2
        const centerY = top + box / 2
        const isRevealed = snapshot.revealed[index] === 1
        const isFlagged = snapshot.flagged[index] === 1
        const isMine = Boolean(snapshot.mines && snapshot.mines[index])
        const isExploded = index === snapshot.explodedIndex
        const isHovered = Boolean(hover && hover.row === row && hover.col === col)

        if (isRevealed) {
          roundedRect(context, left, top, box, box, revealedRadius)
          context.fillStyle = isExploded
            ? imagery
              ? IMAGERY.exploded
              : PALETTE.exploded
            : imagery
              ? IMAGERY.revealed
              : PALETTE.revealed
          context.fill()
          context.strokeStyle = imagery ? IMAGERY.revealedBorder : PALETTE.revealedBorder
          context.lineWidth = 1
          context.stroke()

          const stamp = snapshot.operators ? snapshot.operators[index] : null
          if (stamp && snapshot.profiles) {
            const profile = snapshot.profiles[stamp.playerId]
            if (profile) drawOperatorStamp(context, profile.avatarUrl, left, top, box)
          }
          if (landmarkByCell.has(index)) drawLandmarkMarker(context, left, top, box, true)

          if (isMine) {
            drawMine(context, left, top, box, isExploded ? PALETTE.mineExploded : PALETTE.mine)
          } else {
            const count = snapshot.adjacent ? snapshot.adjacent[index] : 0
            if (count > 0) drawNumber(context, count, centerX, centerY, box)
          }
          continue
        }

        if (isTiny) {
          context.fillStyle = imagery ? IMAGERY.hidden : PALETTE.hidden
          context.fillRect(
            offset.x + col * cellSize,
            offset.y + row * cellSize,
            cellSize + 0.75,
            cellSize + 0.75,
          )
        } else {
          if (box >= 8) {
            roundedRect(context, left, top + Math.max(1, box * 0.09), box, box, radius)
            context.fillStyle = PALETTE.hiddenShadow
            context.fill()
          }

          roundedRect(context, left, top, box, box, radius)
          context.fillStyle = imagery ? IMAGERY.hidden : PALETTE.hidden
          context.fill()

          if (box >= 8) {
            roundedRect(
              context,
              left + 1,
              top + 1,
              box - 2,
              Math.max(2, box * 0.44),
              Math.max(1, radius - 1),
            )
            context.fillStyle = imagery ? IMAGERY.hiddenTop : PALETTE.hiddenTop
            context.fill()
          }

          if (isFlagged) {
            roundedRect(context, left, top, box, box, radius)
            context.fillStyle = PALETTE.flagWash
            context.fill()
          }
        }

        if (!isTiny && landmarkByCell.has(index)) {
          drawLandmarkMarker(context, left, top, box, false)
        }

        if (isLost && isMine && !isFlagged) {
          roundedRect(context, left, top, box, box, revealedRadius)
          context.fillStyle = imagery ? IMAGERY.revealed : PALETTE.revealed
          context.fill()
          context.strokeStyle = imagery ? IMAGERY.revealedBorder : PALETTE.revealedBorder
          context.lineWidth = 1
          context.stroke()
          drawMine(context, left, top, box)
        } else if (isLost && isFlagged && !isMine) {
          drawWrongFlag(context, left, top, box)
        } else if (isFlagged) {
          drawFlag(context, left, top, box)
        } else if (flagMode && isHovered) {
          context.save()
          context.globalAlpha = 0.4
          drawFlag(context, left, top, box)
          context.restore()
        }

        if (isHovered) {
          roundedRect(context, left, top, box, box, radius)
          context.fillStyle = 'rgba(255, 255, 255, 0.28)'
          context.fill()
          context.strokeStyle = flagMode ? PALETTE.flag : PALETTE.accent
          context.lineWidth = 2
          context.stroke()
        }
      }
    }

    if (hasMask && Array.isArray(options.outlines)) {
      context.strokeStyle = PALETTE.landEdge
      context.lineWidth = Math.max(1.4, cellSize * 0.08)
      for (const ring of options.outlines) {
        if (!Array.isArray(ring) || ring.length < 3) continue
        context.beginPath()
        ring.forEach(([x, y], index) => {
          const pointX = offset.x + x * cellSize
          const pointY = offset.y + y * cellSize
          if (index === 0) context.moveTo(pointX, pointY)
          else context.lineTo(pointX, pointY)
        })
        context.closePath()
        context.stroke()
      }
    }

    if (!hasMask) {
      roundedRect(context, offset.x, offset.y, boardWidth, boardHeight, Math.max(6, radius))
      context.strokeStyle = PALETTE.boardBorder
      context.lineWidth = 1
      context.stroke()
    }
  }

  function captureCache() {
    if (cache.width !== canvas.width || cache.height !== canvas.height) {
      cache.width = canvas.width
      cache.height = canvas.height
    }
    cacheContext.setTransform(1, 0, 0, 1, 0, 0)
    cacheContext.clearRect(0, 0, cache.width, cache.height)
    cacheContext.drawImage(canvas, 0, 0)
  }

  function blitCache() {
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.drawImage(cache, 0, 0)
    context.setTransform(view.ratio, 0, 0, view.ratio, 0, 0)
  }

  function drawRevealRipple(current, progress) {
    const snapshot = lastSnapshot
    if (!snapshot) return
    const cellSize = camera.getCellSize()
    if (cellSize < 6) return
    const offset = camera.getOffset()
    const gap = Math.max(1, cellSize * 0.1)
    const box = cellSize - gap
    const eased = easeOutCubic(clamp01(progress))
    const alpha = (1 - eased) * 0.55

    context.save()
    for (const index of current.cells) {
      const row = Math.floor(index / snapshot.cols)
      const col = index % snapshot.cols
      const centerX = offset.x + col * cellSize + cellSize / 2
      const centerY = offset.y + row * cellSize + cellSize / 2
      const ringRadius = box * (0.3 + 0.75 * eased)
      context.strokeStyle = `rgba(96, 148, 214, ${alpha})`
      context.lineWidth = Math.max(1, cellSize * 0.06 * (1 - eased))
      context.beginPath()
      context.arc(centerX, centerY, ringRadius, 0, Math.PI * 2)
      context.stroke()
    }
    context.restore()
  }

  function drawExplosion(current, progress) {
    const snapshot = lastSnapshot
    if (!snapshot) return
    const { width, height } = view
    const cellSize = camera.getCellSize()
    const offset = camera.getOffset()
    const cols = snapshot.cols
    const gap = Math.max(1, cellSize * 0.1)
    const box = Math.max(2, cellSize - gap)
    const index = current.explodedIndex
    const row = Math.floor(index / cols)
    const col = index % cols
    const centerX = offset.x + col * cellSize + cellSize / 2
    const centerY = offset.y + row * cellSize + cellSize / 2

    const veil = 0.62 * (1 - smoothstep(0.18, 0.78, progress))
    if (veil > 0.002) {
      context.fillStyle = `rgba(232, 238, 246, ${veil})`
      context.fillRect(0, 0, width, height)
    }

    const flash = Math.max(0, 1 - progress / 0.22)
    if (flash > 0) {
      const glowRadius = box * (1.6 + 1.2 * (1 - flash))
      const glow = context.createRadialGradient(centerX, centerY, box * 0.1, centerX, centerY, glowRadius)
      glow.addColorStop(0, `rgba(255, 214, 170, ${0.5 * flash})`)
      glow.addColorStop(0.55, `rgba(224, 96, 74, ${0.26 * flash})`)
      glow.addColorStop(1, 'rgba(224, 96, 74, 0)')
      context.fillStyle = glow
      context.beginPath()
      context.arc(centerX, centerY, glowRadius, 0, Math.PI * 2)
      context.fill()
    }

    for (let ring = 0; ring < 3; ring += 1) {
      const local = clamp01((progress - ring * 0.08) / 0.46)
      if (local <= 0 || local >= 1) continue
      const radius = box * (0.45 + 3.1 * easeOutCubic(local))
      context.strokeStyle = `rgba(201, 86, 66, ${(1 - local) * 0.42})`
      context.lineWidth = Math.max(1.2, box * 0.09 * (1 - local))
      context.beginPath()
      context.arc(centerX, centerY, radius, 0, Math.PI * 2)
      context.stroke()
    }

    const shardProgress = clamp01(progress / 0.5)
    if (shardProgress < 1) {
      context.strokeStyle = `rgba(150, 62, 50, ${(1 - shardProgress) * 0.7})`
      context.lineWidth = Math.max(1.4, box * 0.07)
      context.lineCap = 'round'
      context.beginPath()
      for (let shard = 0; shard < 12; shard += 1) {
        const angle = (shard / 12) * Math.PI * 2 + 0.26
        const inner = box * (0.35 + 0.9 * easeOutCubic(shardProgress))
        const outer = inner + box * (0.3 + 0.5 * shardProgress)
        context.moveTo(centerX + Math.cos(angle) * inner, centerY + Math.sin(angle) * inner)
        context.lineTo(centerX + Math.cos(angle) * outer, centerY + Math.sin(angle) * outer)
      }
      context.stroke()
    }
  }

  function runFrame(timestamp) {
    frameId = 0
    const current = animation
    if (!current) return
    const progress = Math.min(1, (timestamp - current.start) / current.duration)
    blitCache()
    if (current.kind === 'explosion') drawExplosion(current, progress)
    else drawRevealRipple(current, progress)

    if (progress < 1) {
      frameId = window.requestAnimationFrame(runFrame)
      return
    }
    animation = null
    if (lastSnapshot) {
      paint(lastSnapshot, lastOptions)
      captureCache()
    }
  }

  function render(snapshot, options = {}) {
    lastSnapshot = snapshot
    lastOptions = options
    if (!ensureSize(snapshot)) return
    paint(snapshot, options)
    captureCache()
    if (animation && !frameId) frameId = window.requestAnimationFrame(runFrame)
  }

  function playReveal(cells) {
    if (!lastSnapshot || !Array.isArray(cells) || cells.length === 0) return
    animation = {
      kind: 'reveal',
      cells: sampleCells(cells, REVEAL_RIPPLE_LIMIT),
      start: performance.now(),
      duration: REVEAL_DURATION_MS,
    }
    if (!frameId) frameId = window.requestAnimationFrame(runFrame)
  }

  function playExplosion(index) {
    if (!lastSnapshot || !Number.isInteger(index) || index < 0) return
    animation = {
      kind: 'explosion',
      explodedIndex: index,
      start: performance.now(),
      duration: EXPLOSION_DURATION_MS,
    }
    if (!frameId) frameId = window.requestAnimationFrame(runFrame)
  }

  function cancelAnimation() {
    if (frameId) {
      window.cancelAnimationFrame(frameId)
      frameId = 0
    }
    if (!animation) return
    animation = null
    if (lastSnapshot && ensureSize(lastSnapshot)) {
      paint(lastSnapshot, lastOptions)
      captureCache()
    }
  }

  return { render, playReveal, playExplosion, cancelAnimation }
}

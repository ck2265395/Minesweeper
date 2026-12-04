// Canvas rendering for the board. All coordinate transforms come from the camera.

const PALETTE = Object.freeze({
  viewport: '#eef2f8',
  water: '#c9dbee',
  landEdge: 'rgba(64, 98, 145, 0.55)',
  board: '#cfd9e8',
  boardBorder: '#b8c5d8',
  hidden: '#eef5fd',
  hiddenSheen: '#fbfdff',
  revealed: '#ffffff',
  revealedBorder: '#e5ebf3',
  exploded: '#fee2e2',
  mine: '#1f2937',
  flag: '#dc2626',
  pole: '#475569',
  accent: '#2563eb',
  wrongFlag: '#94a3b8',
})

const NUMBER_COLORS = Object.freeze([
  '',
  '#2563eb',
  '#15803d',
  '#dc2626',
  '#4338ca',
  '#9a3412',
  '#0f766e',
  '#111827',
  '#64748b',
])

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
  context.fillStyle = NUMBER_COLORS[count] || NUMBER_COLORS[8]
  context.font = `700 ${Math.max(10, Math.round(cellSize * 0.46))}px "Inter", "Segoe UI", sans-serif`
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillText(String(count), centerX, centerY + cellSize * 0.03)
}

function drawFlag(context, left, top, size) {
  const centerX = left + size / 2
  const centerY = top + size / 2
  const poleX = centerX + size * 0.055
  const topY = centerY - size * 0.25
  const bottomY = centerY + size * 0.27

  context.strokeStyle = PALETTE.pole
  context.lineWidth = Math.max(1.5, size * 0.045)
  context.lineCap = 'round'
  context.beginPath()
  context.moveTo(poleX, topY)
  context.lineTo(poleX, bottomY)
  context.moveTo(centerX - size * 0.11, bottomY)
  context.lineTo(centerX + size * 0.14, bottomY)
  context.stroke()

  context.fillStyle = PALETTE.flag
  context.beginPath()
  context.moveTo(poleX, topY)
  context.lineTo(poleX - size * 0.26, topY + size * 0.09)
  context.lineTo(poleX, topY + size * 0.19)
  context.closePath()
  context.fill()
}

function drawMine(context, left, top, size, color = PALETTE.mine) {
  const centerX = left + size / 2
  const centerY = top + size / 2
  const radius = size * 0.19
  const spike = size * 0.3

  context.strokeStyle = color
  context.lineWidth = Math.max(1.3, size * 0.04)
  context.beginPath()
  for (let index = 0; index < 4; index += 1) {
    const angle = (Math.PI / 4) * index
    const offsetX = Math.cos(angle) * spike
    const offsetY = Math.sin(angle) * spike
    context.moveTo(centerX - offsetX, centerY - offsetY)
    context.lineTo(centerX + offsetX, centerY + offsetY)
  }
  context.stroke()

  context.fillStyle = color
  context.beginPath()
  context.arc(centerX, centerY, radius, 0, Math.PI * 2)
  context.fill()

  context.fillStyle = 'rgba(255, 255, 255, 0.72)'
  context.beginPath()
  context.arc(centerX - size * 0.06, centerY - size * 0.06, size * 0.045, 0, Math.PI * 2)
  context.fill()
}

function drawWrongFlag(context, left, top, size) {
  const centerX = left + size / 2
  const centerY = top + size / 2
  const offset = size * 0.2
  context.strokeStyle = PALETTE.wrongFlag
  context.lineWidth = Math.max(1.4, size * 0.05)
  context.lineCap = 'round'
  context.beginPath()
  context.moveTo(centerX - offset, centerY - offset)
  context.lineTo(centerX + offset, centerY + offset)
  context.moveTo(centerX + offset, centerY - offset)
  context.lineTo(centerX - offset, centerY + offset)
  context.stroke()
}

export function createRenderer(canvas, camera) {
  const context = canvas.getContext('2d')
  let view = { width: 0, height: 0, ratio: 1 }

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

  function render(snapshot, options = {}) {
    if (!ensureSize(snapshot)) return

    const { width, height } = view
    const cellSize = camera.getCellSize()
    const offset = camera.getOffset()
    const boardWidth = cellSize * snapshot.cols
    const boardHeight = cellSize * snapshot.rows
    const gap = Math.max(1, Math.round(cellSize * 0.06))
    const inset = gap / 2
    const box = cellSize - gap
    const radius = Math.max(3, cellSize * 0.14)
    const hover = options.hover
    const flagMode = Boolean(options.flagMode)
    const isLost = snapshot.status === 'lost'
    const hasMask = Boolean(snapshot.mask)

    context.clearRect(0, 0, width, height)
    context.fillStyle = hasMask ? PALETTE.water : PALETTE.viewport
    context.fillRect(0, 0, width, height)

    if (!hasMask) {
      roundedRect(context, offset.x, offset.y, boardWidth, boardHeight, Math.max(6, radius))
      context.fillStyle = PALETTE.board
      context.fill()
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
        const isTiny = cellSize < 4

        if (isRevealed) {
          roundedRect(context, left, top, box, box, radius * 0.55)
          context.fillStyle = isExploded ? PALETTE.exploded : PALETTE.revealed
          context.fill()
          context.strokeStyle = PALETTE.revealedBorder
          context.lineWidth = 1
          context.stroke()

          if (isMine) {
            drawMine(context, left, top, box)
          } else {
            const count = snapshot.adjacent ? snapshot.adjacent[index] : 0
            if (count > 0) drawNumber(context, count, centerX, centerY, box)
          }
          continue
        }

        if (isTiny) {
          context.fillStyle = PALETTE.hidden
          context.fillRect(
            offset.x + col * cellSize,
            offset.y + row * cellSize,
            cellSize + 0.75,
            cellSize + 0.75,
          )
        } else {
          roundedRect(context, left, top, box, box, radius)
          context.fillStyle = PALETTE.hidden
          context.fill()

          roundedRect(context, left + 1, top + 1, box - 2, Math.max(2, box * 0.42), radius)
          context.fillStyle = PALETTE.hiddenSheen
          context.fill()
        }

        if (isFlagged) {
          drawFlag(context, left, top, box)
        } else if (isLost && isMine) {
          drawMine(context, left, top, box)
        } else if (flagMode && isHovered) {
          context.save()
          context.globalAlpha = 0.45
          drawFlag(context, left, top, box)
          context.restore()
        }

        if (isLost && isFlagged && !isMine) drawWrongFlag(context, left, top, box)

        if (isHovered) {
          roundedRect(context, left, top, box, box, radius)
          context.fillStyle = 'rgba(255, 255, 255, 0.24)'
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

  return { render }
}

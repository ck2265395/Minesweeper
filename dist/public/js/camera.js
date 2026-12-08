// Screen-to-board camera shared by rendering and input. Pure math, no DOM.

export const CAMERA_DEFAULTS = Object.freeze({
  baseCellSize: 48,
  minZoom: 0.6,
  maxZoom: 4,
  padding: 18,
  maxCellSize: 220,
})

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

export function createCamera(options = {}) {
  const baseCellSize = options.baseCellSize ?? CAMERA_DEFAULTS.baseCellSize
  const minZoom = options.minZoom ?? CAMERA_DEFAULTS.minZoom
  const maxZoom = options.maxZoom ?? CAMERA_DEFAULTS.maxZoom
  const padding = options.padding ?? CAMERA_DEFAULTS.padding
  const maxCellSize = options.maxCellSize ?? CAMERA_DEFAULTS.maxCellSize

  let rows = 0
  let cols = 0
  let viewportWidth = 0
  let viewportHeight = 0
  let fitScale = 1
  let scale = 1
  let offsetX = 0
  let offsetY = 0
  let configured = false

  function getCellSize() {
    return baseCellSize * scale
  }

  function getBoardSize() {
    const cellSize = getCellSize()
    return { width: cols * cellSize, height: rows * cellSize }
  }

  function computeFitScale() {
    if (!rows || !cols || viewportWidth <= 0 || viewportHeight <= 0) return 1
    const usableWidth = Math.max(1, viewportWidth - padding * 2)
    const usableHeight = Math.max(1, viewportHeight - padding * 2)
    return Math.max(
      0.01,
      Math.min(usableWidth / (cols * baseCellSize), usableHeight / (rows * baseCellSize)),
    )
  }

  function clampScale(nextScale) {
    const absoluteMax = maxCellSize / baseCellSize
    const upper = Math.max(fitScale * maxZoom, absoluteMax)
    return clamp(nextScale, fitScale * minZoom, upper)
  }

  function clampOffsets() {
    const board = getBoardSize()
    offsetX =
      board.width <= viewportWidth
        ? (viewportWidth - board.width) / 2
        : clamp(offsetX, viewportWidth - board.width, 0)
    offsetY =
      board.height <= viewportHeight
        ? (viewportHeight - board.height) / 2
        : clamp(offsetY, viewportHeight - board.height, 0)
  }

  function resetView() {
    if (!configured || !rows || !cols) return
    scale = fitScale
    offsetX = (viewportWidth - cols * baseCellSize * scale) / 2
    offsetY = (viewportHeight - rows * baseCellSize * scale) / 2
  }

  function setBoard(nextRows, nextCols) {
    if (
      !Number.isInteger(nextRows) ||
      !Number.isInteger(nextCols) ||
      nextRows < 1 ||
      nextCols < 1
    ) {
      return
    }
    if (nextRows === rows && nextCols === cols) return
    rows = nextRows
    cols = nextCols
    fitScale = computeFitScale()
    if (configured) resetView()
  }

  function setViewport(width, height) {
    if (!(width > 0) || !(height > 0)) return false
    if (configured && width === viewportWidth && height === viewportHeight) return true

    const hadView = configured && viewportWidth > 0 && viewportHeight > 0
    const worldCenterX = hadView ? (viewportWidth / 2 - offsetX) / scale : 0
    const worldCenterY = hadView ? (viewportHeight / 2 - offsetY) / scale : 0
    const relativeZoom = hadView && fitScale > 0 ? scale / fitScale : 1

    viewportWidth = width
    viewportHeight = height
    fitScale = computeFitScale()

    if (!hadView) {
      configured = true
      resetView()
      return true
    }

    scale = clampScale(fitScale * relativeZoom)
    offsetX = width / 2 - worldCenterX * scale
    offsetY = height / 2 - worldCenterY * scale
    clampOffsets()
    return true
  }

  function zoomBy(factor, anchorX = viewportWidth / 2, anchorY = viewportHeight / 2) {
    if (!Number.isFinite(factor) || factor <= 0 || !configured) return false
    const nextScale = clampScale(scale * factor)
    if (Math.abs(nextScale - scale) < 1e-9) return false

    const boardX = (anchorX - offsetX) / scale
    const boardY = (anchorY - offsetY) / scale
    scale = nextScale
    offsetX = anchorX - boardX * scale
    offsetY = anchorY - boardY * scale
    clampOffsets()
    return true
  }

  function panBy(deltaX, deltaY) {
    if (!configured || (!deltaX && !deltaY)) return false
    offsetX += deltaX
    offsetY += deltaY
    clampOffsets()
    return true
  }

  function setView(nextView = {}) {
    if (!configured) return false
    if (Number.isFinite(nextView.scale)) scale = clampScale(nextView.scale)
    if (Number.isFinite(nextView.offsetX)) offsetX = nextView.offsetX
    if (Number.isFinite(nextView.offsetY)) offsetY = nextView.offsetY
    clampOffsets()
    return true
  }

  function getOffset() {
    return { x: offsetX, y: offsetY }
  }

  function getState() {
    return {
      rows,
      cols,
      viewportWidth,
      viewportHeight,
      fitScale,
      scale,
      offsetX,
      offsetY,
      cellSize: getCellSize(),
      zoomPercent: fitScale > 0 ? (scale / fitScale) * 100 : 100,
    }
  }

  function cellRect(row, col) {
    const cellSize = getCellSize()
    return {
      left: offsetX + col * cellSize,
      top: offsetY + row * cellSize,
      size: cellSize,
    }
  }

  // Converts client/screen coordinates into a board cell through the same camera math.
  function screenToCell(screenX, screenY, rect = { left: 0, top: 0 }) {
    if (!configured || !rows || !cols) return null
    const x = screenX - (rect.left ?? 0)
    const y = screenY - (rect.top ?? 0)
    if (x < 0 || y < 0 || x >= viewportWidth || y >= viewportHeight) return null

    const cellSize = getCellSize()
    if (cellSize <= 0) return null
    const col = Math.floor((x - offsetX) / cellSize)
    const row = Math.floor((y - offsetY) / cellSize)
    if (row < 0 || col < 0 || row >= rows || col >= cols) return null
    return { row, col }
  }

  return {
    setBoard,
    setViewport,
    resetView,
    zoomBy,
    panBy,
    setView,
    getState,
    getOffset,
    getCellSize,
    getBoardSize,
    getZoomPercent: () => (fitScale > 0 ? (scale / fitScale) * 100 : 100),
    cellRect,
    screenToCell,
  }
}

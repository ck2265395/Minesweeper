// Pointer, wheel, and touch gestures for the board canvas.

const DRAG_THRESHOLD_PX = 8

function sameCell(left, right) {
  if (left === right) return true
  if (!left || !right) return false
  return left.row === right.row && left.col === right.col
}

function distance(left, right) {
  return Math.hypot(left.clientX - right.clientX, left.clientY - right.clientY)
}

export function attachInput(canvas, options) {
  const {
    camera,
    getWheelMode,
    onTap,
    onFlag,
    onHover,
    onViewChange,
    onGestureStart,
  } = options

  const activePointers = new Map()
  let hoverCell = null
  let primary = null
  let pinch = null
  let suppressTap = false

  function getRect() {
    return canvas.getBoundingClientRect()
  }

  function cellAt(clientX, clientY) {
    return camera.screenToCell(clientX, clientY, getRect())
  }

  function setHover(cell) {
    if (sameCell(hoverCell, cell)) return
    hoverCell = cell
    onHover(cell)
  }

  function beginViewChange() {
    setHover(null)
    onGestureStart()
  }

  function startPinch() {
    const points = [...activePointers.values()]
    if (points.length !== 2) return
    const rect = getRect()
    const first = points[0]
    const second = points[1]
    const centerX = (first.clientX + second.clientX) / 2 - rect.left
    const centerY = (first.clientY + second.clientY) / 2 - rect.top
    const state = camera.getState()

    pinch = {
      ids: [first.pointerId, second.pointerId],
      startDistance: Math.max(1, distance(first, second)),
      startScale: state.scale,
      worldX: (centerX - state.offsetX) / state.scale,
      worldY: (centerY - state.offsetY) / state.scale,
    }
    primary = null
    suppressTap = true
    beginViewChange()
  }

  function updatePinch() {
    if (!pinch) return
    const first = activePointers.get(pinch.ids[0])
    const second = activePointers.get(pinch.ids[1])
    if (!first || !second) return

    const rect = getRect()
    const centerX = (first.clientX + second.clientX) / 2 - rect.left
    const centerY = (first.clientY + second.clientY) / 2 - rect.top
    const ratio = distance(first, second) / pinch.startDistance

    camera.setView({ scale: pinch.startScale * ratio })
    const appliedScale = camera.getState().scale
    camera.setView({
      offsetX: centerX - pinch.worldX * appliedScale,
      offsetY: centerY - pinch.worldY * appliedScale,
    })
    onViewChange()
  }

  function handlePointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (event.pointerType === 'touch') event.preventDefault()

    try {
      canvas.setPointerCapture(event.pointerId)
    } catch (error) {
      // Synthetic or unsupported pointer capture is safe to ignore.
    }

    activePointers.set(event.pointerId, {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      clientX: event.clientX,
      clientY: event.clientY,
    })

    if (activePointers.size === 2) {
      startPinch()
      return
    }
    if (activePointers.size > 2) return

    primary = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      startCell: cellAt(event.clientX, event.clientY),
      moved: false,
    }
    suppressTap = false
  }

  function handlePointerMove(event) {
    const tracked = activePointers.get(event.pointerId)
    if (tracked) {
      tracked.clientX = event.clientX
      tracked.clientY = event.clientY
    }

    if (pinch) {
      if (activePointers.size >= 2) updatePinch()
      return
    }

    if (primary && event.pointerId === primary.pointerId) {
      const deltaX = event.clientX - primary.lastX
      const deltaY = event.clientY - primary.lastY
      const travelled = Math.hypot(
        event.clientX - primary.startX,
        event.clientY - primary.startY,
      )

      if (!primary.moved && travelled > DRAG_THRESHOLD_PX) {
        primary.moved = true
        suppressTap = true
        canvas.classList.add('is-panning')
        beginViewChange()
      }

      primary.lastX = event.clientX
      primary.lastY = event.clientY

      if (primary.moved) {
        if (camera.panBy(deltaX, deltaY)) onViewChange()
      } else if (event.pointerType === 'mouse') {
        setHover(cellAt(event.clientX, event.clientY))
      }
      return
    }

    if (event.pointerType === 'mouse') {
      setHover(cellAt(event.clientX, event.clientY))
    }
  }

  function handlePointerUp(event) {
    const wasTracked = activePointers.delete(event.pointerId)
    try {
      canvas.releasePointerCapture(event.pointerId)
    } catch (error) {
      // Ignore release failures for synthetic pointers.
    }

    if (pinch) {
      if (pinch.ids.includes(event.pointerId)) {
        pinch = null
        suppressTap = true
      }
      if (activePointers.size === 0) {
        suppressTap = false
        setHover(null)
      }
      return
    }

    if (!wasTracked || !primary || primary.pointerId !== event.pointerId) {
      if (activePointers.size === 0) suppressTap = false
      return
    }

    const gesture = primary
    primary = null
    canvas.classList.remove('is-panning')

    const shouldTap = !gesture.moved && !suppressTap && gesture.startCell !== null
    suppressTap = false

    if (shouldTap) {
      onTap(gesture.startCell)
    } else if (event.pointerType === 'mouse') {
      setHover(cellAt(event.clientX, event.clientY))
    }
  }

  function handlePointerCancel(event) {
    activePointers.delete(event.pointerId)
    primary = null
    pinch = null
    suppressTap = activePointers.size > 0
    canvas.classList.remove('is-panning')
    if (activePointers.size === 0) {
      suppressTap = false
      setHover(null)
    }
  }

  canvas.addEventListener('pointerdown', handlePointerDown)
  canvas.addEventListener('pointermove', handlePointerMove)
  canvas.addEventListener('pointerup', handlePointerUp)
  canvas.addEventListener('pointercancel', handlePointerCancel)
  canvas.addEventListener('pointerleave', () => {
    if (!primary && !pinch) setHover(null)
  })

  canvas.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    if ((primary && primary.moved) || pinch) return
    const cell = cellAt(event.clientX, event.clientY)
    if (cell) onFlag(cell)
  })

  canvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault()
      const rect = getRect()
      const anchorX = event.clientX - rect.left
      const anchorY = event.clientY - rect.top
      const unit =
        event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? camera.getState().viewportHeight
            : 1
      const deltaX = event.deltaX * unit
      const deltaY = event.deltaY * unit
      const zoomIntent = event.ctrlKey || event.metaKey || getWheelMode() === 'zoom'

      let changed = false
      if (zoomIntent) {
        changed = camera.zoomBy(Math.exp(-deltaY * 0.0015), anchorX, anchorY)
      } else {
        changed = camera.panBy(-deltaX, -deltaY)
      }
      if (!changed) return
      beginViewChange()
      onViewChange()
    },
    { passive: false },
  )
}

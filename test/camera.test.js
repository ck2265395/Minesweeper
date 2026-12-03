import test from 'node:test'
import assert from 'node:assert/strict'

import { createCamera } from '../public/js/camera.js'

function setupCamera() {
  const camera = createCamera()
  camera.setBoard(10, 10)
  camera.setViewport(800, 600)
  return camera
}

test('screen-to-cell hit testing stays correct after zooming', () => {
  const camera = setupCamera()
  const rect = { left: 60, top: 40 }
  const anchorX = 60 + 400
  const anchorY = 40 + 300

  const before = camera.screenToCell(anchorX, anchorY, rect)
  assert.notEqual(before, null)

  camera.zoomBy(2, 400, 300)
  const after = camera.screenToCell(anchorX, anchorY, rect)
  assert.deepEqual(after, before)
})

test('cell centers keep resolving after zoom and pan', () => {
  const camera = setupCamera()
  const rect = { left: 25, top: 15 }

  camera.zoomBy(2.2, 400, 300)
  camera.panBy(-90, 40)

  const target = camera.cellRect(3, 4)
  const screenX = rect.left + target.left + target.size / 2
  const screenY = rect.top + target.top + target.size / 2

  assert.deepEqual(camera.screenToCell(screenX, screenY, rect), { row: 3, col: 4 })
})

test('zooming is clamped to the configured range', () => {
  const camera = setupCamera()

  camera.zoomBy(100)
  assert.equal(Math.round(camera.getZoomPercent()), 400)

  camera.zoomBy(0.0001)
  assert.equal(Math.round(camera.getZoomPercent()), 60)
})

test('viewport resize keeps the relative zoom level', () => {
  const camera = setupCamera()
  camera.zoomBy(1.5)
  assert.equal(Math.round(camera.getZoomPercent()), 150)

  camera.setViewport(400, 500)
  assert.equal(Math.round(camera.getZoomPercent()), 150)
})

test('reset view returns to a centered fit and margins miss the board', () => {
  const camera = setupCamera()
  const rect = { left: 0, top: 0 }

  camera.zoomBy(3)
  camera.panBy(-200, -150)
  camera.resetView()

  assert.equal(Math.round(camera.getZoomPercent()), 100)
  assert.equal(camera.screenToCell(10, 10, rect), null)

  const target = camera.cellRect(5, 5)
  const screenX = target.left + target.size / 2
  const screenY = target.top + target.size / 2
  assert.deepEqual(camera.screenToCell(screenX, screenY, rect), { row: 5, col: 5 })
})

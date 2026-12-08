import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createDeltaMerger, createEventStream, mergeFeed } from '../public/js/stream.js'
import { createSharedWorld } from '../server/shared-world.js'
import { createStateStore } from '../server/world-state.js'

const silentLogger = { info() {}, warn() {}, error() {}, log() {} }

test('mergeFeed dedupes by id, orders by time and keeps the newest window', () => {
  const merged = mergeFeed(
    [
      { id: 'a', at: 30 },
      { id: 'b', at: 10 },
    ],
    [
      { id: 'b', at: 10 },
      { id: 'c', at: 20 },
      { id: 'bad' },
    ],
    3,
  )
  assert.deepEqual(
    merged.map((item) => item.id),
    ['b', 'c', 'a'],
  )

  const limited = mergeFeed([], [{ id: 'x', at: 1 }, { id: 'y', at: 2 }], 1)
  assert.deepEqual(
    limited.map((item) => item.id),
    ['y'],
  )
})

test('delta merger applies increasing seq, ignores duplicates and asks for resync on gaps', () => {
  const merger = createDeltaMerger({ version: 5 })

  assert.equal(merger.accept({ seq: 6, regionKey: 'ZZ:r1' }).action, 'apply')
  assert.equal(merger.version, 6)
  assert.equal(merger.accept({ seq: 6, regionKey: 'ZZ:r1' }).action, 'duplicate')
  assert.equal(merger.accept({ seq: 4 }).action, 'duplicate')

  const gap = merger.accept({ seq: 9 })
  assert.equal(gap.action, 'resync')
  assert.equal(gap.expected, 7)
  assert.equal(merger.version, 6, 'a gap must not advance the merged version')

  merger.reset(9)
  assert.equal(merger.version, 9)
  assert.equal(merger.resyncCount, 1)
  assert.equal(merger.accept({ seq: 10 }).action, 'apply')
})

test('delta merger dedupes actions, honours reset-all and merges feed ordered by time', () => {
  const merger = createDeltaMerger({ version: 0 })

  assert.equal(merger.accept({ seq: 1, actionId: 'act-1' }).action, 'apply')
  assert.equal(merger.accept({ seq: 2, actionId: 'act-1' }).action, 'duplicate')

  merger.accept({ seq: 3, feed: [{ id: 'hit:act-1', at: 200 }] })
  merger.accept({ seq: 4, feed: [{ id: 'hit:act-1', at: 200 }, { id: 'conquest:act-2', at: 100 }] })
  assert.deepEqual(
    merger.feed.map((item) => item.id),
    ['conquest:act-2', 'hit:act-1'],
  )

  merger.accept({ seq: 5, type: 'reset-all' })
  assert.deepEqual(merger.feed, [])

  merger.applySnapshot({ version: 20, feed: [{ id: 'hit:act-9', at: 5 }] })
  assert.equal(merger.version, 20)
  assert.deepEqual(
    merger.feed.map((item) => item.id),
    ['hit:act-9'],
  )
  assert.equal(merger.accept({ seq: 20 }).action, 'duplicate')
  assert.equal(merger.accept({ seq: 21 }).action, 'apply')
})

test('shared world keeps a monotonic sequence in local file mode', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'minesweeper-shared-'))
  const store = createStateStore({
    filePath: path.join(dir, 'world-state.json'),
    saveDelayMs: 5,
    logger: silentLogger,
  })
  await store.load()

  const shared = createSharedWorld({ store, logger: silentLogger })
  assert.equal(shared.enabled, false)

  try {
    const token = await shared.beginWrite()
    assert.equal(token.ok, true)
    const first = await shared.commit(token.token, {
      type: 'region',
      regionKey: 'ZZ:r1',
      region: { isoA2: 'ZZ', regionId: 'r1', revealed: ['0:0'] },
    })
    assert.equal(first.seq, 1)
    assert.equal(store.state.seq, 1)

    const second = await shared.commit(token.token, { type: 'reset-all' })
    assert.equal(second.seq, 2)
    assert.equal(shared.seq, 2)
    assert.equal(store.state.seq, 2)

    await shared.abort(token.token)
    await store.flush()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('store keeps the live feed unique and capped', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'minesweeper-feed-'))
  const store = createStateStore({
    filePath: path.join(dir, 'world-state.json'),
    saveDelayMs: 5,
    logger: silentLogger,
  })
  await store.load()

  try {
    store.appendFeed({ id: 'hit:a', at: 1 })
    store.appendFeed({ id: 'hit:a', at: 1 })
    store.appendFeed({ id: 'conquest:b', at: 2 })
    assert.deepEqual(
      store.state.feed.map((item) => item.id),
      ['hit:a', 'conquest:b'],
    )

    store.clearFeed()
    assert.deepEqual(store.state.feed, [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('event stream reports lifecycle with a fake EventSource', () => {
  const statuses = []
  const events = []
  class FakeEventSource {
    constructor(url) {
      this.url = url
      FakeEventSource.instance = this
      this.listeners = new Map()
    }

    addEventListener(name, handler) {
      this.listeners.set(name, handler)
    }

    open() {
      this.onopen()
    }

    emit(name, payload) {
      const handler = this.listeners.get(name)
      if (handler) handler({ data: JSON.stringify(payload) })
    }

    close() {}
  }

  const stream = createEventStream({
    url: '/test-events',
    EventSourceImpl: FakeEventSource,
    handlers: {
      onStatus(status) {
        statuses.push(status)
      },
      delta(payload) {
        events.push(payload)
      },
    },
  })

  stream.start()
  assert.equal(stream.status, 'connecting')
  FakeEventSource.instance.open()
  assert.equal(stream.status, 'open')
  FakeEventSource.instance.emit('delta', { seq: 3 })
  assert.deepEqual(events, [{ seq: 3 }])

  stream.stop()
  assert.equal(stream.status, 'closed')
  assert.deepEqual(statuses, ['connecting', 'open', 'closed'])
})

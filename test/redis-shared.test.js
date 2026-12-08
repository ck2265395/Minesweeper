// Redis-backed shared-world integration test. Skipped unless REDIS_TEST_URL is
// provided, so the default `node --test` run stays offline:
//   REDIS_TEST_URL=redis://127.0.0.1:6390/0 node --test test/redis-shared.test.js
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createRedisClient } from '../server/redis-client.js'
import { createSharedWorld } from '../server/shared-world.js'
import { createStateStore } from '../server/world-state.js'

const REDIS_URL = process.env.REDIS_TEST_URL || ''
const silentLogger = { info() {}, warn() {}, error() {}, log() {} }

function regionState(regionId, revealed = []) {
  return { isoA2: 'ZZ', regionId, revealed, flagged: [], operators: {} }
}

test(
  'shared world converges across instances through Redis',
  { skip: REDIS_URL ? false : 'set REDIS_TEST_URL to run' },
  async () => {
    const prefix = `minesweeper:test:${randomBytes(4).toString('hex')}:`
    const keys = {
      seq: `${prefix}seq`,
      events: `${prefix}events`,
      snapshot: `${prefix}snapshot`,
      lock: `${prefix}lock`,
    }
    const dir = await mkdtemp(path.join(tmpdir(), 'minesweeper-redis-'))
    const raw = createRedisClient({ url: REDIS_URL, logger: silentLogger })
    const worlds = []
    const stores = []

    async function makeStore(name) {
      const store = createStateStore({
        filePath: path.join(dir, name),
        saveDelayMs: 5,
        logger: silentLogger,
      })
      await store.load()
      stores.push(store)
      return store
    }

    try {
      const storeA = await makeStore('a.json')
      storeA.state.regions['ZZ:r1'] = regionState('r1', ['0:0'])
      const worldA = createSharedWorld({
        store: storeA,
        redisUrl: REDIS_URL,
        prefix,
        instanceId: 'A',
        pollMs: 40,
        logger: silentLogger,
      })
      worlds.push(worldA)
      await worldA.bootstrap()
      assert.equal(worldA.enabled, true)

      const storeB = await makeStore('b.json')
      const remoteEvents = []
      const worldB = createSharedWorld({
        store: storeB,
        redisUrl: REDIS_URL,
        prefix,
        instanceId: 'B',
        pollMs: 40,
        now: Date.now,
        logger: silentLogger,
        onRemoteEvent: (event) => remoteEvents.push(event),
      })
      worlds.push(worldB)
      await worldB.bootstrap()
      assert.ok(storeB.state.regions['ZZ:r1'], 'bootstrap restores the seeded snapshot')

      const tokenA = await worldA.beginWrite()
      assert.equal(tokenA.ok, true)
      const first = await worldA.commit(tokenA.token, {
        type: 'region',
        regionKey: 'ZZ:r1',
        region: regionState('r1', ['0:0', '0:1']),
      })
      assert.equal(first.seq, 1)

      await worldB.pull()
      assert.equal(worldB.seq, 1)
      assert.deepEqual(storeB.state.regions['ZZ:r1'].revealed, ['0:0', '0:1'])
      assert.equal(remoteEvents.length, 1, 'remote instances receive the delta event')

      // A stale writer commits while A owns the lock (expired lock simulation).
      const stale = await worldA.beginWrite()
      assert.equal(stale.ok, true)
      assert.equal(Number(await raw.send('INCR', keys.seq)), 2)
      await raw.send(
        'RPUSH',
        keys.events,
        JSON.stringify({ seq: 2, type: 'region', regionKey: 'ZZ:r2', region: regionState('r2') }),
      )
      const conflicted = await worldA.commit(stale.token, {
        type: 'region',
        regionKey: 'ZZ:r1',
        region: regionState('r1', ['0:0', '0:1', '0:2']),
      })
      assert.equal(conflicted.conflict, true)
      assert.equal(worldA.seq, 2)
      assert.ok(storeA.state.regions['ZZ:r2'], 'conflict re-syncs the remote change first')

      const retry = await worldA.beginWrite()
      assert.equal(retry.ok, true)
      const third = await worldA.commit(retry.token, {
        type: 'region',
        regionKey: 'ZZ:r3',
        region: regionState('r3'),
      })
      assert.equal(third.seq, 3)

      // The lock blocks a second writer until the owner releases it.
      const held = await worldA.beginWrite()
      assert.equal(held.ok, true)
      const busy = await worldB.beginWrite()
      assert.equal(busy.ok, false)
      assert.equal(busy.reason, 'world-busy')
      await worldA.abort(held.token)

      // A lock left by a crashed instance expires and can be taken over.
      await raw.send('SET', keys.lock, 'dead-instance', 'PX', 120)
      const recovered = await worldB.beginWrite()
      assert.equal(recovered.ok, true)
      await worldB.abort(recovered.token)

      // A fresh instance restores the same world from snapshot + event chain.
      const storeC = await makeStore('c.json')
      const worldC = createSharedWorld({
        store: storeC,
        redisUrl: REDIS_URL,
        prefix,
        instanceId: 'C',
        logger: silentLogger,
      })
      worlds.push(worldC)
      await worldC.bootstrap()
      assert.equal(worldC.seq, 3)
      assert.ok(storeC.state.regions['ZZ:r1'])
      assert.ok(storeC.state.regions['ZZ:r2'])
      assert.ok(storeC.state.regions['ZZ:r3'])
      assert.deepEqual(storeC.state.regions['ZZ:r1'].revealed, ['0:0', '0:1'])
    } finally {
      for (const world of worlds) world.stop()
      for (const store of stores) await store.flush()
      try {
        await raw.send('DEL', keys.seq, keys.events, keys.snapshot, keys.lock)
      } catch (error) {
        // best effort cleanup
      }
      raw.close()
      await rm(dir, { recursive: true, force: true })
    }
  },
)

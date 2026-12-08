// In-memory presence and region occupancy.
//
// Presence is per browser connection (clientId). Online players are aggregated
// by stable identity so several tabs count once. Region ownership is per
// player: at most one region at a time, and it expires when no heartbeat or
// action mentions that region for longer than the TTL.

// Clients are expected to renew roughly every PRESENCE_RENEW_MS; an entry that
// has not renewed for PRESENCE_TTL_MS is considered gone.
export const PRESENCE_RENEW_MS = 5 * 1000
export const PRESENCE_TTL_MS = 18 * 1000

export function regionKeyOf(isoA2, regionId) {
  return `${isoA2}:${regionId}`
}

export function createPresenceService({ ttlMs = PRESENCE_TTL_MS, now = () => Date.now() } = {}) {
  // clientId -> { openId, lastSeen, key, isoA2, regionId }
  const connections = new Map()
  // regionKey -> { openId, at }
  const owners = new Map()
  // openId -> regionKey
  const playerRegion = new Map()

  function prune() {
    const at = now()
    for (const [clientId, entry] of connections) {
      if (at - entry.lastSeen > ttlMs) connections.delete(clientId)
    }
    for (const [key, owner] of owners) {
      if (at - owner.at <= ttlMs) continue
      owners.delete(key)
      if (playerRegion.get(owner.openId) === key) playerRegion.delete(owner.openId)
    }
  }

  function track({ openId, clientId, region }) {
    if (!clientId) return
    connections.set(clientId, {
      openId,
      lastSeen: now(),
      key: region ? region.key : null,
      isoA2: region ? region.isoA2 : null,
      regionId: region ? region.regionId : null,
    })
  }

  function heartbeat({ openId, clientId, region }) {
    prune()
    track({ openId, clientId, region })
    if (!region) return
    const owner = owners.get(region.key)
    if (owner && owner.openId === openId) {
      owner.at = now()
      return
    }
    // A live player in a free region owns it: this lets the next spectator
    // take over as soon as the previous operator leaves or times out.
    if (!owner) claim({ openId, key: region.key })
  }

  function enter({ openId, clientId, isoA2, regionId }) {
    prune()
    const key = regionKeyOf(isoA2, regionId)
    track({ openId, clientId, region: { key, isoA2, regionId } })
    const owner = owners.get(key)
    if (owner && owner.openId !== openId) {
      return { role: 'spectator', operatorOpenId: owner.openId }
    }
    const previous = playerRegion.get(openId)
    if (previous && previous !== key) owners.delete(previous)
    owners.set(key, { openId, at: now() })
    playerRegion.set(openId, key)
    return { role: 'operator', operatorOpenId: openId }
  }

  // Called before a game action. A free region is claimed by the actor, which
  // keeps the server authoritative without requiring a separate enter call.
  function claim({ openId, key }) {
    prune()
    const owner = owners.get(key)
    if (owner && owner.openId !== openId) return false
    const previous = playerRegion.get(openId)
    if (previous && previous !== key) owners.delete(previous)
    owners.set(key, { openId, at: now() })
    playerRegion.set(openId, key)
    return true
  }

  function touch({ openId, key }) {
    const owner = owners.get(key)
    if (owner && owner.openId === openId) owner.at = now()
  }

  function leave({ openId, clientId, key }) {
    prune()
    if (clientId) connections.delete(clientId)
    const target = key || playerRegion.get(openId)
    if (!target) return
    const stillHere = [...connections.values()].some(
      (entry) => entry.openId === openId && entry.key === target,
    )
    if (stillHere) return
    const owner = owners.get(target)
    if (owner && owner.openId === openId) {
      owners.delete(target)
      playerRegion.delete(openId)
    }
  }

  function operatorOf(key) {
    prune()
    return owners.get(key) || null
  }

  function isOperator(key, openId) {
    const owner = operatorOf(key)
    return Boolean(owner && owner.openId === openId)
  }

  // Aggregated online list: one entry per stable identity, using the most
  // recently seen connection to decide where that player currently is.
  function online() {
    prune()
    const latest = new Map()
    for (const entry of connections.values()) {
      const current = latest.get(entry.openId)
      if (!current || entry.lastSeen >= current.lastSeen) latest.set(entry.openId, entry)
    }
    return [...latest.values()].map((entry) => {
      const region = entry.key ? { isoA2: entry.isoA2, regionId: entry.regionId } : null
      return {
        openId: entry.openId,
        lastSeen: entry.lastSeen,
        region,
        role: region ? (isOperator(entry.key, entry.openId) ? 'operator' : 'spectator') : null,
      }
    })
  }

  return {
    heartbeat,
    enter,
    claim,
    touch,
    leave,
    operatorOf,
    isOperator,
    online,
    prune,
  }
}

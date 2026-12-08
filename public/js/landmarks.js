// Preset landmark cells. Shared by the server (authoritative mine layout and
// snapshots) and the browser (badge rendering and memory anchoring).
// Each landmark carries its true longitude/latitude; the actual cell is derived
// from the region grid and snapped to the nearest land cell.

const DEG = Math.PI / 180
const MAX_SNAP_RADIUS = 96

export const LANDMARKS = Object.freeze([
  {
    id: 'pyramid',
    isoA2: 'EG',
    regionId: 'EG-GZ',
    lng: 31.1325,
    lat: 29.9765,
    name: '吉萨金字塔',
    badge: '金字塔',
    description: '吉萨高原上的胡夫金字塔，古埃及第四王朝的陵寝。',
    source: '埃及 · 吉萨',
  },
  {
    id: 'eiffel',
    isoA2: 'FR',
    regionId: 'FR-75',
    lng: 2.2945,
    lat: 48.8584,
    name: '埃菲尔铁塔',
    badge: '铁塔',
    description: '为 1889 年巴黎世博会而建，铁塔高约 330 米。',
    source: '法国 · 巴黎',
  },
  {
    id: 'fuji',
    isoA2: 'JP',
    regionId: 'JP-19',
    lng: 138.7274,
    lat: 35.3606,
    name: '富士山',
    badge: '富士',
    description: '日本最高峰，海拔 3776 米的活火山。',
    source: '日本 · 山梨',
  },
  {
    id: 'opera',
    isoA2: 'AU',
    regionId: 'AU-X02~',
    lng: 151.2153,
    lat: -33.8568,
    name: '悉尼歌剧院',
    badge: '歌剧院',
    description: '悉尼港畔的白帆屋顶，20 世纪建筑代表作。',
    source: '澳大利亚 · 悉尼',
  },
  {
    id: 'liberty',
    isoA2: 'US',
    regionId: 'US-NY',
    lng: -74.0445,
    lat: 40.6892,
    name: '自由女神像',
    badge: '自由',
    description: '1886 年落成的自由女神像，手持火炬俯瞰纽约港。',
    source: '美国 · 纽约',
  },
  {
    id: 'wall',
    isoA2: 'CN',
    regionId: 'CN-BJ',
    lng: 116.5704,
    lat: 40.4319,
    name: '万里长城',
    badge: '长城',
    description: '横亘北方的万里长城，现存多为明长城。',
    source: '中国 · 北京',
  },
  {
    id: 'colosseum',
    isoA2: 'IT',
    regionId: 'IT-RM',
    lng: 12.4924,
    lat: 41.8902,
    name: '罗马斗兽场',
    badge: '斗兽场',
    description: '公元 80 年落成的椭圆形竞技场，古罗马的象征。',
    source: '意大利 · 罗马',
  },
  {
    id: 'taj',
    isoA2: 'IN',
    regionId: 'IN-UP',
    lng: 78.0421,
    lat: 27.1751,
    name: '泰姬陵',
    badge: '泰姬陵',
    description: '莫卧儿皇帝沙贾汗为爱妃修建的白色大理石陵墓。',
    source: '印度 · 阿格拉',
  },
  {
    id: 'redeemer',
    isoA2: 'BR',
    regionId: 'BR-RJ',
    lng: -43.2105,
    lat: -22.9519,
    name: '基督像',
    badge: '基督像',
    description: '里约热内卢科尔科瓦多山顶的基督像。',
    source: '巴西 · 里约',
  },
  {
    id: 'stonehenge',
    isoA2: 'GB',
    regionId: 'GB-WIL',
    lng: -1.8262,
    lat: 51.1789,
    name: '巨石阵',
    badge: '巨石阵',
    description: '索尔兹伯里平原上的史前巨石阵。',
    source: '英国 · 威尔特郡',
  },
])

function mercatorDeg(lat) {
  const clamped = Math.min(85, Math.max(-85, lat))
  return Math.log(Math.tan(Math.PI / 4 + (clamped * DEG) / 2)) / DEG
}

function indexOf(cols, row, col) {
  return row * cols + col
}

function isLand(mask, rows, cols, row, col, taken) {
  if (row < 0 || col < 0 || row >= rows || col >= cols) return false
  return mask[indexOf(cols, row, col)] === 1 && !taken.has(indexOf(cols, row, col))
}

// Projects a true coordinate onto a region grid. US grids store longitudes in
// the 180..360 range, so negative western longitudes are shifted.
export function projectToCell(grid, isoA2, lng, lat) {
  if (!grid || !Number.isFinite(lng) || !Number.isFinite(lat)) return null
  const originLng = Number(grid.originLng)
  const cellLng = Number(grid.cellLng)
  const cellSize = Number(grid.cellSizeMercator)
  if (!Number.isFinite(originLng) || !Number.isFinite(cellLng) || !Number.isFinite(cellSize)) {
    return null
  }
  let shifted = lng
  if (isoA2 === 'US' && shifted < 0) shifted += 360
  const row = Math.floor((mercatorDeg(Number(grid.originLat)) - mercatorDeg(lat)) / cellSize)
  const col = Math.floor((shifted - originLng) / cellLng)
  if (!Number.isFinite(row) || !Number.isFinite(col)) return null
  return { row, col }
}

export function snapToLand({ mask, rows, cols, row, col, taken = new Set() }) {
  if (!mask || !Number.isInteger(rows) || !Number.isInteger(cols)) return null
  const startRow = Math.min(rows - 1, Math.max(0, Math.round(row)))
  const startCol = Math.min(cols - 1, Math.max(0, Math.round(col)))
  if (isLand(mask, rows, cols, startRow, startCol, taken)) {
    return { row: startRow, col: startCol, index: indexOf(cols, startRow, startCol) }
  }
  const limit = Math.min(MAX_SNAP_RADIUS, Math.max(rows, cols))
  for (let radius = 1; radius <= limit; radius += 1) {
    let best = null
    let bestDistance = Infinity
    for (let dr = -radius; dr <= radius; dr += 1) {
      for (let dc = -radius; dc <= radius; dc += 1) {
        if (Math.max(Math.abs(dr), Math.abs(dc)) !== radius) continue
        const nextRow = startRow + dr
        const nextCol = startCol + dc
        if (!isLand(mask, rows, cols, nextRow, nextCol, taken)) continue
        const distance = dr * dr + dc * dc
        if (distance < bestDistance) {
          bestDistance = distance
          best = { row: nextRow, col: nextCol, index: indexOf(cols, nextRow, nextCol) }
        }
      }
    }
    if (best) return best
  }
  return null
}

// Resolves every landmark authored for this region into a safe land cell.
// A landmark whose true coordinate falls outside the authored region (for
// example the Sydney Opera House, whose mainland region is not in the dataset)
// is clamped into the grid and snapped to the closest land cell.
export function landmarksForRegion(isoA2, regionId, grid, mask) {
  if (!grid || !mask) return []
  const rows = Number(grid.rows)
  const cols = Number(grid.cols)
  if (!Number.isInteger(rows) || !Number.isInteger(cols)) return []
  const taken = new Set()
  const resolved = []
  for (const landmark of LANDMARKS) {
    if (landmark.isoA2 !== isoA2 || landmark.regionId !== regionId) continue
    const projected = projectToCell(grid, isoA2, landmark.lng, landmark.lat)
    if (!projected) continue
    const cell = snapToLand({
      mask,
      rows,
      cols,
      row: projected.row,
      col: projected.col,
      taken,
    })
    if (!cell) continue
    taken.add(cell.index)
    resolved.push({
      id: landmark.id,
      name: landmark.name,
      badge: landmark.badge,
      description: landmark.description,
      source: landmark.source,
      lng: landmark.lng,
      lat: landmark.lat,
      row: cell.row,
      col: cell.col,
      cellIndex: cell.index,
    })
  }
  return resolved
}

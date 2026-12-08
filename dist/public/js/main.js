// Entry point: globe overview -> country map -> region board, one shared store.

import { attachInput } from './input.js'
import {
  getAuth,
  initAuth,
  refreshAuth,
  logout,
  onAuthChange,
  registerAccount,
  loginWithPassword,
  sendCode,
} from './auth.js'
import { createCamera } from './camera.js'
import { createCountryView } from './country.js'
import { createGlobe } from './globe.js'
import { dedupeConquests } from './rules.js'
import { createRenderer } from './renderer.js'
import { GAME_STATUS } from './state.js'
import { createStore, VIEW } from './store.js'
import { createEventStream } from './stream.js'
import { createSolar } from './solar.js'
import { createSound } from './sound.js'
import { loadSoundEnabled, loadWheelMode, saveSoundEnabled, saveWheelMode } from './storage.js'
import {
  drawGridImagery,
  getTileStatus,
  onTilesChanged,
  resetTileStatus,
} from './tiles.js'

const DRAG_THRESHOLD_PX = 6
const DOUBLE_TAP_MS = 320
const BASE_CELL_SIZE = 48
// Large regions would otherwise be framed at ~2px per cell, where the grid is
// invisible. Zoom in a little on entry; the whole shape stays reachable by zooming out.
const MIN_FIT_CELL_PX = 6
const HINT_TEXT = Object.freeze({
  [VIEW.GLOBE]: '拖动旋转 · 滚轮缩放 · 点击国家进入',
  [VIEW.COUNTRY]: '点击高亮省份进入雷区',
})

const STATUS_TEXT = Object.freeze({
  [GAME_STATUS.READY]: '准备开始',
  [GAME_STATUS.PLAYING]: '进行中',
  [GAME_STATUS.WON]: '已完成',
  [GAME_STATUS.LOST]: '触雷',
})

const REGION_STATUS_TEXT = Object.freeze({
  idle: '未开始',
  [GAME_STATUS.READY]: '未开始',
  [GAME_STATUS.PLAYING]: '进行中',
  [GAME_STATUS.WON]: '已完成',
  [GAME_STATUS.LOST]: '触雷',
})

// One small national-flavoured line shown when a region is conquered.
const COUNTRY_EGGS = Object.freeze({
  CN: '长城与山河在此交汇，龙的传人继续前行。',
  JP: '富士山下的樱花，为这片土地开了。',
  FR: '塞纳河畔的灯火，为征服者点亮。',
  US: '自由火炬越过山海，照到新大陆。',
  GB: '巨石阵沉默千年，见证又一次落子。',
  IT: '古罗马的石阶，记住了这一步。',
  IN: '泰姬陵的倒影，映出新的足迹。',
  BR: '基督像张开双臂，拥抱这片土地。',
  EG: '金字塔的砂砾，掩不住新的传说。',
  AU: '南半球的星空，为这片海岸亮起。',
})

const mapCanvas = document.querySelector('#map-canvas')
const boardCanvas = document.querySelector('#board-canvas')
const viewport = document.querySelector('#viewport')
const countryList = document.querySelector('#country-list')
const searchInput = document.querySelector('#search-input')
const filterBar = document.querySelector('#filter-bar')
const breadcrumb = document.querySelector('#breadcrumb')
const backButton = document.querySelector('#back-button')
const hud = document.querySelector('#hud')
const viewHint = document.querySelector('#view-hint')
const toast = document.querySelector('#toast')
const lightToggle = document.querySelector('#light-toggle')
const solarToggle = document.querySelector('#solar-toggle')
const mapStatus = document.querySelector('#map-status')
const boardTools = document.querySelector('#board-tools')
const seedInput = document.querySelector('#seed-input')
const newGameButton = document.querySelector('#new-game')
const applySeedButton = document.querySelector('#apply-seed')
const zoomOutButton = document.querySelector('#zoom-out')
const zoomInButton = document.querySelector('#zoom-in')
const zoomResetButton = document.querySelector('#zoom-reset')
const flagModeButton = document.querySelector('#flag-mode')
const wheelModeSelect = document.querySelector('#wheel-mode')
const soundToggle = document.querySelector('#sound-toggle')
const authBar = document.querySelector('#auth-bar')
const resetAllButton = document.querySelector('#reset-all')
const authGate = document.querySelector('#auth-gate')
const authGateNote = document.querySelector('#auth-gate-note')
const authGateDismiss = document.querySelector('#auth-gate-dismiss')
const authTabs = document.querySelector('#auth-tabs')
const authForm = document.querySelector('#auth-form')
const authEmail = document.querySelector('#auth-email')
const authCode = document.querySelector('#auth-code')
const authCodeField = document.querySelector('#auth-code-field')
const authSendCode = document.querySelector('#auth-send-code')
const authPassword = document.querySelector('#auth-password')
const authName = document.querySelector('#auth-name')
const authNameField = document.querySelector('#auth-name-field')
const authSubmit = document.querySelector('#auth-submit')
const onlineCount = document.querySelector('#online-count')
const onlineList = document.querySelector('#online-list')
const openMyProfileButton = document.querySelector('#open-my-profile')
const roleBanner = document.querySelector('#role-banner')
const roleTag = document.querySelector('#role-tag')
const roleText = document.querySelector('#role-text')
const roleTakeover = document.querySelector('#role-takeover')
const profileGate = document.querySelector('#profile-gate')
const profileClose = document.querySelector('#profile-close')
const profileBody = document.querySelector('#profile-body')
const regionStrip = document.querySelector('#region-strip')
const regionHonour = document.querySelector('#region-honour')
const regionMemory = document.querySelector('#region-memory')
const openMemoryButton = document.querySelector('#open-memory')
const openLeaderboardButton = document.querySelector('#open-leaderboard')
const leaderboardGate = document.querySelector('#leaderboard-gate')
const leaderboardClose = document.querySelector('#leaderboard-close')
const leaderboardList = document.querySelector('#leaderboard-list')
const leaderboardEmpty = document.querySelector('#leaderboard-empty')
const landmarkGate = document.querySelector('#landmark-gate')
const landmarkBadge = document.querySelector('#landmark-badge')
const landmarkName = document.querySelector('#landmark-name')
const landmarkDesc = document.querySelector('#landmark-desc')
const landmarkSource = document.querySelector('#landmark-source')
const landmarkClose = document.querySelector('#landmark-close')
const celebrateGate = document.querySelector('#celebrate-gate')
const celebrateTitle = document.querySelector('#celebrate-title')
const celebrateCopy = document.querySelector('#celebrate-copy')
const celebrateEgg = document.querySelector('#celebrate-egg')
const celebrateClose = document.querySelector('#celebrate-close')
const memoryGate = document.querySelector('#memory-gate')
const memoryForm = document.querySelector('#memory-form')
const memoryClose = document.querySelector('#memory-close')
const memoryHint = document.querySelector('#memory-hint')
const memoryAnchorMode = document.querySelector('#memory-anchor-mode')
const memoryCellField = document.querySelector('#memory-cell-field')
const memoryCellInput = document.querySelector('#memory-cell-input')
const memoryPickButton = document.querySelector('#memory-pick')
const memoryCoordField = document.querySelector('#memory-coord-field')
const memoryLng = document.querySelector('#memory-lng')
const memoryLat = document.querySelector('#memory-lat')
const memoryTitle = document.querySelector('#memory-title')
const memoryBodyInput = document.querySelector('#memory-body')
const memoryBadge = document.querySelector('#memory-badge')
const memoryNote = document.querySelector('#memory-note')
const liveFeed = document.querySelector('#live-feed')
const liveFeedToggle = document.querySelector('#live-feed-toggle')
const liveFeedList = document.querySelector('#live-feed-list')
const liveFeedEmpty = document.querySelector('#live-feed-empty')
const liveFeedCount = document.querySelector('#live-feed-count')

const camera = createCamera()
const sound = createSound({ enabled: loadSoundEnabled() })
const renderer = createRenderer(boardCanvas, camera)
const globe = createGlobe(mapCanvas, {
  onFlagLoad: () => {
    if (store && store.getView().name === VIEW.GLOBE) renderMap()
  },
  onTextureChange: () => {
    if (store && store.getView().name === VIEW.GLOBE) renderMap()
    updateMapStatus()
  },
})
const country = createCountryView(mapCanvas)
const solar = createSolar(mapCanvas, {
  onEarth: () => exitSolar(),
})

let store = null
let wheelMode = loadWheelMode()
let flagMode = false
let hoverIso = null
let hoverCode = null
let hoverCell = null
let lastTap = null
let activeFilter = 'all'
let mapDrag = null
let toastTimer = 0
let authState = getAuth()
let authMode = 'login'
let codeSecondsLeft = 0
let codeTimer = 0
let authPending = false
let actionPending = false
let clientId = getClientId()
let presenceState = { total: 0, online: [] }
let profileOpenId = ''
const expanded = new Set()
let currentRegionTag = ''
let lastRegionStatus = ''
const discoveredLandmarks = new Set()
const landmarkQueue = []
let memoryContext = null
let pickMemoryCell = false
let leaderboardOpen = false
let solarActive = false
let eventStream = null
let realtimeStatus = 'idle'
let realtimeOpened = false
let liveFeedItems = []
let feedFollow = true
let feedCollapsed = false

// Per-tab connection id: several tabs of one account stay one online player.
function getClientId() {
  try {
    const existing = sessionStorage.getItem('minesweeper.clientId')
    if (existing) return existing
    const created = createActionId()
    sessionStorage.setItem('minesweeper.clientId', created)
    return created
  } catch (error) {
    return createActionId()
  }
}

function createActionId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/* ---------- helpers ---------- */

function formatDuration(elapsedMs) {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function span(className, text) {
  const element = document.createElement('span')
  element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

function avatarNode(entry, className) {
  if (entry.avatarUrl) {
    const image = document.createElement('img')
    image.className = className
    image.src = entry.avatarUrl
    image.alt = ''
    image.referrerPolicy = 'no-referrer'
    image.loading = 'lazy'
    return image
  }
  return span(`${className} is-fallback`, (entry.name || '?').slice(0, 1).toUpperCase())
}

const AVATAR_SIZE = 160
const AVATAR_INPUT_MAX_BYTES = 5 * 1024 * 1024
const AVATAR_TYPES = /^image\/(?:png|jpeg|webp)$/

// Crop the chosen image to a square and compress it in the browser so the
// server only stores a small data URL (no upload directory needed).
function readAvatarFile(file) {
  return new Promise((resolve, reject) => {
    if (!file || !AVATAR_TYPES.test(file.type || '')) {
      reject(new Error('invalid-type'))
      return
    }
    if (file.size > AVATAR_INPUT_MAX_BYTES) {
      reject(new Error('too-large'))
      return
    }
    const objectUrl = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(objectUrl)
      const canvas = document.createElement('canvas')
      canvas.width = AVATAR_SIZE
      canvas.height = AVATAR_SIZE
      const context = canvas.getContext('2d')
      const side = Math.min(image.width, image.height)
      const sx = (image.width - side) / 2
      const sy = (image.height - side) / 2
      context.drawImage(image, sx, sy, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE)
      // Keep the alpha channel: transparent logos would otherwise turn black
      // when flattened into JPEG.
      resolve(canvas.toDataURL('image/png'))
    }
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('decode-failed'))
    }
    image.src = objectUrl
  })
}

function regionLabelOf(region) {
  if (!region) return '空闲'
  const country = store.countries.find((item) => item.isoA2 === region.isoA2)
  const meta = store.regionsOf(region.isoA2).find((item) => item.regionId === region.regionId)
  const countryName = country ? country.zhName : region.isoA2
  const regionName = meta ? meta.nameZh : region.regionId
  return `${countryName} · ${regionName}`
}

function formatRelative(at) {
  if (!at) return ''
  const delta = Date.now() - Number(at)
  if (delta < 60 * 1000) return '刚刚'
  if (delta < 60 * 60 * 1000) return `${Math.floor(delta / 60000)} 分钟前`
  if (delta < 24 * 60 * 60 * 1000) return `${Math.floor(delta / 3600000)} 小时前`
  return `${Math.floor(delta / 86400000)} 天前`
}

function showToast(text, duration = 2200) {
  toast.textContent = text
  toast.classList.add('is-visible')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => toast.classList.remove('is-visible'), duration)
}

function isMapView() {
  return store.getView().name !== VIEW.REGION
}

/* ---------- account ---------- */

function isAdmin() {
  return Boolean(authState.user && authState.user.isAdmin)
}

function isAuthDisabled() {
  return Boolean(authState.config && authState.config.authEnabled === false)
}

function authErrorMessage(code) {
  const messages = {
    'invalid-email': '请输入有效的邮箱地址',
    'invalid-code': '请输入 6 位邮箱验证码',
    'code-missing': '请先获取邮箱验证码',
    'code-invalid': '验证码不正确',
    'code-expired': '验证码已过期，请重新获取',
    'code-locked': '验证码尝试次数过多，请重新获取',
    'code-too-frequent': '发送太频繁，请稍后再试',
    'code-rate-limited': '该邮箱 1 小时内发送次数过多',
    'email-exists': '该邮箱已注册，请直接登录',
    'weak-password': '密码长度需为 8 到 72 位',
    'invalid-credentials': '邮箱或密码错误',
    'too-many-attempts': '尝试次数过多，请稍后再试',
  }
  return messages[code] || '操作未完成，请重试'
}

function setAuthNote(text, tone = '') {
  authGateNote.textContent = text || ''
  authGateNote.hidden = !text
  authGateNote.classList.toggle('is-error', tone === 'error')
  authGateNote.classList.toggle('is-success', tone === 'success')
}

function setAuthMode(mode) {
  authMode = mode === 'register' ? 'register' : 'login'
  const isRegister = authMode === 'register'
  for (const tab of authTabs.querySelectorAll('[data-mode]')) {
    const active = tab.dataset.mode === authMode
    tab.classList.toggle('is-active', active)
    tab.setAttribute('aria-selected', String(active))
  }
  authCodeField.hidden = !isRegister
  authNameField.hidden = !isRegister
  authSubmit.textContent = isRegister ? '注册并登录' : '登录'
  authPassword.autocomplete = isRegister ? 'new-password' : 'current-password'
  setAuthNote('')
}

function showAuthGate() {
  if (isAuthDisabled()) return
  authGate.hidden = false
  setAuthMode('login')
  authEmail.focus()
}

function hideAuthGate() {
  authGate.hidden = true
  setAuthNote('')
}

function stopCodeCooldown() {
  if (codeTimer) clearInterval(codeTimer)
  codeTimer = 0
  codeSecondsLeft = 0
  authSendCode.disabled = false
  authSendCode.textContent = '发送验证码'
}

function startCodeCooldown(seconds = 60) {
  stopCodeCooldown()
  codeSecondsLeft = seconds
  authSendCode.disabled = true
  authSendCode.textContent = `${codeSecondsLeft} 秒后可重发`
  codeTimer = setInterval(() => {
    codeSecondsLeft -= 1
    if (codeSecondsLeft <= 0) {
      stopCodeCooldown()
      return
    }
    authSendCode.textContent = `${codeSecondsLeft} 秒后可重发`
  }, 1000)
}

async function handleSendCode() {
  const email = authEmail.value.trim()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    setAuthNote('请输入有效的邮箱地址', 'error')
    authEmail.focus()
    return
  }
  authSendCode.disabled = true
  let result
  try {
    result = await sendCode(email)
  } catch (error) {
    authSendCode.disabled = false
    setAuthNote('网络异常，请稍后重试', 'error')
    return
  }
  if (!result.ok) {
    authSendCode.disabled = false
    setAuthNote(authErrorMessage(result.reason), 'error')
    return
  }
  if (result.devCode) {
    authCode.value = result.devCode
    setAuthNote(`开发模式验证码：${result.devCode}（已自动填入）`, 'success')
  } else {
    setAuthNote('验证码已发送，请查收邮箱', 'success')
  }
  startCodeCooldown()
}

async function handleAuthSubmit(event) {
  event.preventDefault()
  if (authPending) return
  const email = authEmail.value.trim()
  const password = authPassword.value
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    setAuthNote('请输入有效的邮箱地址', 'error')
    authEmail.focus()
    return
  }
  if (authMode === 'register' && !/^\d{6}$/.test(authCode.value.trim())) {
    setAuthNote('请输入 6 位邮箱验证码', 'error')
    authCode.focus()
    return
  }
  if (password.length < 8) {
    setAuthNote('密码至少 8 位', 'error')
    authPassword.focus()
    return
  }

  authPending = true
  authSubmit.disabled = true
  try {
    const result =
      authMode === 'register'
        ? await registerAccount({
            email,
            code: authCode.value.trim(),
            password,
            name: authName.value.trim(),
          })
        : await loginWithPassword(email, password)
    if (!result.ok) {
      setAuthNote(authErrorMessage(result.reason), 'error')
      return
    }
    const registered = authMode === 'register'
    hideAuthGate()
    showToast(registered ? '注册成功，已登录' : '登录成功', 2600)
  } catch (error) {
    setAuthNote('网络异常，请稍后重试', 'error')
  } finally {
    authPending = false
    authSubmit.disabled = false
  }
}

function renderAuthBar() {
  const user = authState.user
  if (isAuthDisabled()) {
    authBar.replaceChildren(span('auth-guest', '游客模式 · 无需登录'))
    return
  }
  if (!user) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'auth-login'
    button.textContent = '登录 / 注册'
    button.addEventListener('click', showAuthGate)
    authBar.replaceChildren(button)
    return
  }
  const wrap = document.createElement('div')
  wrap.className = 'auth-user'
  if (user.avatarUrl) {
    const avatar = document.createElement('img')
    avatar.className = 'auth-avatar'
    avatar.src = user.avatarUrl
    avatar.alt = ''
    avatar.referrerPolicy = 'no-referrer'
    wrap.append(avatar)
  } else {
    wrap.append(span('auth-avatar-fallback', (user.name || '?').slice(0, 1).toUpperCase()))
  }
  const identity = document.createElement('div')
  identity.className = 'auth-identity'
  identity.title = `胜局 ${user.wins || 0} · 揭格 ${user.reveals || 0}`
  identity.append(span('auth-name', user.name || '玩家'))
  identity.append(span('auth-meta', user.email || `胜局 ${user.wins || 0} · 揭格 ${user.reveals || 0}`))
  wrap.append(identity)
  if (user.isAdmin) wrap.append(span('auth-badge', '管理员'))
  const logoutButton = document.createElement('button')
  logoutButton.type = 'button'
  logoutButton.className = 'auth-logout'
  logoutButton.textContent = '退出'
  logoutButton.addEventListener('click', handleLogout)
  wrap.append(logoutButton)
  authBar.replaceChildren(wrap)
}

function syncAdminTools() {
  const editable = isAdmin()
  const seedField = seedInput.closest('.seed-field')
  if (seedField) seedField.hidden = !editable
  newGameButton.hidden = !editable
  applySeedButton.hidden = !editable
  resetAllButton.hidden = !editable
}

function applyAuth(next) {
  authState = next
  renderAuthBar()
  syncAdminTools()
  renderOnlinePanel()
}

async function handleLogout() {
  hideAuthGate()
  await logout()
  showToast('已退出登录，共享世界只读', 3200)
}

async function handleAuthExpired() {
  await refreshAuth()
  showAuthGate()
  showToast('登录已失效，请重新登录', 3500)
}

onAuthChange((next) => {
  applyAuth(next)
  if (!store) return
  if (next.user) sendHeartbeat()
  else store.leavePresence()
  refreshPresence()
  store
    .refreshWorld()
    .then(() => {
      renderHud()
      renderSidebar()
    })
    .catch(() => {})
  if (store.getView().name === VIEW.REGION) {
    store
      .refreshCurrentGame()
      .then(() => {
        renderBoard()
        renderHud()
        renderRoleBanner()
      })
      .catch(() => {})
  }
})

/* ---------- map imagery status ---------- */

function syncLightToggle() {
  const isGlobe = store && store.getView().name === VIEW.GLOBE
  lightToggle.hidden = !isGlobe
  const mode = globe.getLightMode()
  for (const button of lightToggle.querySelectorAll('button')) {
    button.classList.toggle('is-active', button.dataset.light === mode)
  }
}

function updateMapStatus() {
  if (!store) return
  const view = store.getView()
  let text = ''
  let isError = false
  if (view.name === VIEW.GLOBE) {
    const state = globe.getTextureState()
    if (state.day === 'failed' || state.night === 'failed') {
      text = '卫星贴图加载失败，已回退轮廓'
      isError = true
    } else if (state.day === 'loading' || state.night === 'loading') {
      text = '卫星地表贴图加载中…'
    }
  } else {
    const stats = getTileStatus()
    if (stats.failed > 0 && stats.ready === 0) {
      text = '卫星瓦片加载失败，请检查网络'
      isError = true
    } else if (stats.loading > 0) {
      text = `卫星瓦片加载中 ${stats.ready}/${stats.ready + stats.loading}`
    }
  }
  mapStatus.textContent = text
  mapStatus.hidden = !text
  mapStatus.classList.toggle('is-error', isError)
}

function ensureMapSurface() {
  const parent = mapCanvas.parentElement
  const width = parent ? parent.clientWidth : 0
  const height = parent ? parent.clientHeight : 0
  if (!width || !height) return null
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  if (mapCanvas.width !== Math.round(width * dpr) || mapCanvas.height !== Math.round(height * dpr)) {
    mapCanvas.width = Math.round(width * dpr)
    mapCanvas.height = Math.round(height * dpr)
  }
  const context = mapCanvas.getContext('2d')
  context.setTransform(dpr, 0, 0, dpr, 0, 0)
  return { context, width, height }
}

// Satellite imagery behind the translucent region board on the map canvas.
function renderRegionImagery() {
  const grid = store.getGrid()
  if (!grid) return
  const surface = ensureMapSurface()
  if (!surface) return
  const { context, width, height } = surface
  context.clearRect(0, 0, width, height)
  const water = context.createLinearGradient(0, 0, 0, height)
  water.addColorStop(0, '#102030')
  water.addColorStop(1, '#060d16')
  context.fillStyle = water
  context.fillRect(0, 0, width, height)
  const state = camera.getState()
  drawGridImagery(context, {
    width,
    height,
    offsetX: state.offsetX,
    offsetY: state.offsetY,
    cellSize: state.cellSize,
    grid,
  })
}

for (const button of lightToggle.querySelectorAll('button')) {
  button.addEventListener('click', () => {
    globe.setLightMode(button.dataset.light)
    syncLightToggle()
    if (store && store.getView().name === VIEW.GLOBE) renderMap()
  })
}

solarToggle.addEventListener('click', () => {
  if (solarActive) exitSolar()
  else enterSolar()
})

resetAllButton.addEventListener('click', async () => {
  if (!isAdmin()) return
  const confirmed = window.confirm(
    '重置全部世界？所有区域、战绩与实况都会清空，玩家身份、当前操作资格与地区记忆会保留。',
  )
  if (!confirmed) return
  const result = await store.resetAll()
  if (!result || !result.ok) {
    if (result && result.authRequired) {
      await handleAuthExpired()
      return
    }
    showToast(result && result.status === 403 ? '仅管理员可以重置全部' : '重置全部失败，请重试')
    return
  }
  renderer.cancelAnimation()
  hoverCell = null
  lastTap = null
  renderLiveFeed([])
  syncView()
  renderBoard()
  showToast('世界已重置，战绩与实况已清空')
})

onTilesChanged(() => {
  if (!store) return
  const view = store.getView()
  if (view.name === VIEW.COUNTRY) {
    renderMap()
  } else if (view.name === VIEW.REGION) {
    renderRegionImagery()
    updateMapStatus()
  }
})

/* ---------- chrome (breadcrumb / hud / hint) ---------- */

function buildCrumb(label, current, onClick) {
  const element = document.createElement('button')
  element.type = 'button'
  element.className = current ? 'crumb is-current' : 'crumb'
  element.textContent = label
  if (!current && onClick) element.addEventListener('click', onClick)
  return element
}

function renderBreadcrumb() {
  const view = store.getView()
  const nodes = [buildCrumb('地球总览', view.name === VIEW.GLOBE, () => goGlobe())]
  if (view.name !== VIEW.GLOBE) {
    const info = store.getCountry()
    nodes.push(span('crumb-sep', '›'))
    nodes.push(
      buildCrumb(
        info ? info.zhName : view.isoA2,
        view.name === VIEW.COUNTRY,
        () => goCountry(view.isoA2),
      ),
    )
  }
  if (view.name === VIEW.REGION) {
    const meta = store.getRegionMeta()
    nodes.push(span('crumb-sep', '›'))
    nodes.push(buildCrumb(meta ? meta.nameZh : view.regionId, true))
  }
  breadcrumb.replaceChildren(...nodes)
  backButton.hidden = view.name === VIEW.GLOBE
}

function hudStat(label, value, tone) {
  const wrapper = document.createElement('div')
  wrapper.className = 'hud-stat'
  wrapper.append(span('hud-label', label))
  const valueElement = span('hud-value', value)
  if (tone) valueElement.classList.add(tone)
  wrapper.append(valueElement)
  return wrapper
}

function renderHud() {
  const view = store.getView()
  const nodes = []
  const me = store.getPlayer()
  nodes.push(hudStat('我的积分', String(me ? me.score || 0 : 0), 'is-accent'))

  if (view.name === VIEW.GLOBE) {
    let playableCountries = 0
    let playableRegions = 0
    let playingRegions = 0
    let doneRegions = 0
    for (const item of store.countries) {
      if (!item.isPlayable) continue
      playableCountries += 1
      const summary = store.summary(item.isoA2)
      playableRegions += summary.playable
      playingRegions += summary.playing
      doneRegions += summary.done
    }
    nodes.push(hudStat('可玩国家', String(playableCountries)))
    nodes.push(hudStat('可玩区域', String(playableRegions)))
    nodes.push(hudStat('进行中', String(playingRegions), playingRegions ? 'is-accent' : 'is-muted'))
    nodes.push(hudStat('已完成', `${doneRegions}/${playableRegions}`))
  } else if (view.name === VIEW.COUNTRY) {
    const summary = store.summary(view.isoA2)
    nodes.push(hudStat('可玩区域', String(summary.playable)))
    nodes.push(hudStat('进行中', String(summary.playing), summary.playing ? 'is-accent' : 'is-muted'))
    nodes.push(hudStat('已完成', `${summary.done}/${summary.playable}`))
  } else {
    const snapshot = store.getSnapshot()
    const meta = store.getRegionMeta()
    if (snapshot) {
      const landCells = snapshot.landCells || snapshot.rows * snapshot.cols
      const revealedMine = snapshot.explodedIndex >= 0 ? 1 : 0
      const revealedSafe = Math.max(0, Math.min(snapshot.revealedCount - revealedMine, landCells))
      nodes.push(hudStat('剩余雷数', String(Math.max(0, snapshot.minesRemaining))))
      nodes.push(hudStat('用时', formatDuration(snapshot.elapsedMs)))
      nodes.push(hudStat('进度', `${revealedSafe} / ${landCells}`))
      nodes.push(
        hudStat('最佳用时', meta && meta.bestMs ? formatDuration(meta.bestMs) : '—', 'is-muted'),
      )
      const pill = document.createElement('div')
      pill.className = 'status-pill'
      pill.dataset.state = snapshot.status
      pill.append(span('status-dot'))
      pill.append(span('', STATUS_TEXT[snapshot.status]))
      nodes.push(pill)
    }
  }

  hud.replaceChildren(...nodes)
}

/* ---------- sidebar ---------- */

function matchesQuery(item, query) {
  if (!query) return true
  const name = String(item.zhName || '').toLowerCase()
  const english = String(item.englishName || '').toLowerCase()
  const iso = String(item.isoA2 || '').toLowerCase()
  return name.includes(query) || english.includes(query) || iso.includes(query)
}

function matchesFilter(regions) {
  if (activeFilter === 'playing') return regions.some((region) => region.status === GAME_STATUS.PLAYING)
  if (activeFilter === 'done') return regions.some((region) => region.status === GAME_STATUS.WON)
  return true
}

function buildRegionItem(isoA2, region) {
  const item = document.createElement('button')
  item.type = 'button'
  item.className = 'region-item'
  item.dataset.iso = isoA2
  item.dataset.region = region.regionId
  if (!region.playable) item.classList.add('is-locked')
  item.append(span('region-name', region.nameZh))
  const status = span('region-status', REGION_STATUS_TEXT[region.status] || '未开放')
  if (region.status === GAME_STATUS.PLAYING) status.classList.add('is-playing')
  if (region.status === GAME_STATUS.WON) status.classList.add('is-done')
  item.append(status)
  if (region.playable) item.append(span('region-pct', `${region.revealedPct}%`))
  return item
}

function renderSidebar() {
  const view = store.getView()
  const query = searchInput.value.trim().toLowerCase()
  const entries = store.countries
    .map((item) => {
      const regions = item.isPlayable ? store.regionsOf(item.isoA2) : []
      const summary = item.isPlayable ? store.summary(item.isoA2) : null
      return { item, regions, summary }
    })
    .filter(({ item, regions }) => matchesQuery(item, query) && matchesFilter(regions))
    .sort((left, right) => {
      const playableDelta = Number(right.item.isPlayable) - Number(left.item.isPlayable)
      if (playableDelta !== 0) return playableDelta
      return String(left.item.zhName).localeCompare(String(right.item.zhName), 'zh-CN')
    })

  if (entries.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'list-empty'
    empty.textContent = '没有匹配的国家'
    countryList.replaceChildren(empty)
    return
  }

  const fragment = document.createDocumentFragment()
  for (const { item, regions, summary } of entries) {
    const row = document.createElement('div')
    row.className = 'country-row'
    if (view.isoA2 === item.isoA2 && view.name !== VIEW.GLOBE) row.classList.add('is-current')

    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'country-button'
    button.dataset.iso = item.isoA2
    if (/^[A-Za-z]{2}$/.test(item.isoA2 || '')) {
      const flag = document.createElement('img')
      flag.className = 'country-flag'
      flag.src = `data/flags/${item.isoA2.toLowerCase()}.png`
      flag.alt = ''
      flag.decoding = 'async'
      button.append(flag)
    } else {
      button.append(span('country-flag', item.emoji || '🏳️'))
    }
    button.append(span('country-name', item.zhName))

    if (summary) {
      const badgeText = `${summary.done}/${summary.playable}`
      const badge = span('country-badge', badgeText)
      if (summary.playing > 0) badge.classList.add('is-playing')
      else if (summary.playable > 0 && summary.done === summary.playable) badge.classList.add('is-done')
      button.append(badge)
    }
    row.append(button)

    if (item.isPlayable) {
      const chevron = document.createElement('button')
      chevron.type = 'button'
      chevron.className = 'row-chevron'
      chevron.dataset.toggle = item.isoA2
      const isOpen = expanded.has(item.isoA2) || view.isoA2 === item.isoA2
      chevron.setAttribute('aria-expanded', String(isOpen))
      chevron.textContent = isOpen ? '−' : '+'
      row.append(chevron)
    }

    fragment.append(row)

    const isOpen = item.isPlayable && (expanded.has(item.isoA2) || view.isoA2 === item.isoA2)
    if (isOpen) {
      const sublist = document.createElement('div')
      sublist.className = 'region-list'
      for (const region of regions.filter((entry) => entry.playable)) {
        sublist.append(buildRegionItem(item.isoA2, region))
      }
      fragment.append(sublist)
    }
  }
  countryList.replaceChildren(fragment)
}

/* ---------- presence: online panel / role banner ---------- */

function renderOnlinePanel() {
  onlineCount.textContent = String(presenceState.total || 0)
  openMyProfileButton.hidden = !authState.user

  if (presenceState.online.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'online-empty'
    empty.textContent = '暂无玩家在线'
    onlineList.replaceChildren(empty)
    return
  }

  const fragment = document.createDocumentFragment()
  for (const entry of presenceState.online) {
    const row = document.createElement('div')
    row.className = 'online-item'
    if (entry.isMe) row.classList.add('is-me')

    const main = document.createElement('button')
    main.type = 'button'
    main.className = 'online-main'
    main.dataset.open = entry.openId
    main.append(avatarNode(entry, 'online-avatar'))

    const copy = document.createElement('div')
    copy.className = 'online-copy'
    const nameRow = document.createElement('div')
    nameRow.className = 'online-name-row'
    nameRow.append(span('online-name', entry.name || '玩家'))
    if (entry.isMe) nameRow.append(span('online-tag', '我'))
    if (entry.isAdmin) nameRow.append(span('online-tag is-admin', '管理员'))
    copy.append(nameRow)

    const meta = document.createElement('div')
    meta.className = 'online-meta'
    meta.append(span('online-score', `积分 ${entry.score || 0}`))
    const place = entry.region
      ? `${entry.region.role === 'spectator' ? '观战中' : '游玩中'} · ${regionLabelOf(entry.region)}`
      : '空闲'
    meta.append(span('online-place', place))
    copy.append(meta)

    main.append(copy)
    row.append(main)

    if (entry.region && !entry.isMe) {
      const watch = document.createElement('button')
      watch.type = 'button'
      watch.className = 'online-watch'
      watch.dataset.watch = entry.openId
      watch.textContent = '观战'
      row.append(watch)
    }

    fragment.append(row)
  }
  onlineList.replaceChildren(fragment)
}

function renderRoleBanner() {
  const view = store.getView()
  if (view.name !== VIEW.REGION) {
    roleBanner.hidden = true
    return
  }
  const operator = store.getOperator()
  if (store.getRole() !== 'spectator' || !operator) {
    roleBanner.hidden = true
    return
  }
  const meta = store.getRegionMeta()
  roleBanner.hidden = false
  roleTag.textContent = '观战'
  roleText.textContent = `${operator.name || '其他玩家'} 正在操作${
    meta ? `「${meta.nameZh}」` : '该区域'
  }，你当前为只读`
  roleTakeover.hidden = true
}

/* ---------- live feed & realtime ---------- */

function formatFeedTime(at) {
  const date = new Date(Number(at) || Date.now())
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function feedPlaceOf(item) {
  const flag = countryFlag(item.isoA2)
  const name = countryNameOf(item.isoA2)
  return `${flag} ${name}${item.regionId ? ` · ${item.regionId}` : ''}`.trim()
}

function buildFeedRow(item) {
  const conquest = item.type === 'conquest'
  const row = document.createElement('div')
  row.className = `feed-item ${conquest ? 'is-conquest' : 'is-hit'}`
  row.append(avatarNode({ name: item.name, avatarUrl: item.avatarUrl }, 'feed-avatar'))
  const copy = document.createElement('div')
  copy.className = 'feed-copy'
  const head = document.createElement('div')
  head.className = 'feed-head'
  if (conquest) head.append(span('feed-trophy', '🏆'))
  head.append(span('feed-name', item.name || '玩家'))
  head.append(span('feed-action', conquest ? '征服了这片土地' : '踩中了地雷'))
  copy.append(head)
  copy.append(span('feed-place', feedPlaceOf(item)))
  copy.append(span('feed-time', formatFeedTime(item.at)))
  row.append(copy)
  return row
}

function renderLiveFeed(items) {
  if (Array.isArray(items)) liveFeedItems = items
  const list = liveFeedItems.slice(-1000)
  liveFeedCount.textContent = String(list.length)
  liveFeedEmpty.hidden = list.length > 0

  const scroller = liveFeedList
  const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 60
  const follow = feedFollow || nearBottom
  const previousTop = scroller.scrollTop
  scroller.replaceChildren(...list.map(buildFeedRow))
  if (follow) {
    scroller.scrollTop = scroller.scrollHeight
    feedFollow = true
  } else {
    scroller.scrollTop = previousTop
  }
}

function currentRegionKeyOf() {
  const view = store.getView()
  return view.name === VIEW.REGION ? `${view.isoA2}:${view.regionId}` : ''
}

function refreshFromStore() {
  renderHud()
  renderSidebar()
  renderOnlinePanel()
  renderRoleBanner()
  renderLiveFeed(store.getFeed())
  if (store.getView().name === VIEW.REGION) renderBoard()
  else renderActiveView()
}

function handleRealtimeSnapshot(payload) {
  if (!payload) return
  store.applySnapshotEvent(payload)
  const online = Array.isArray(payload.online) ? payload.online : []
  presenceState = { total: online.length, online }
  refreshFromStore()
  if (leaderboardOpen) loadLeaderboard()
}

async function realignRealtime() {
  try {
    await store.resync()
    refreshFromStore()
  } catch (error) {
    showToast('实时数据正在重新对齐')
  }
}

function handleRealtimeDelta(event) {
  if (!event) return
  const result = store.applyDelta(event)
  if (result.resync) {
    realignRealtime()
    return
  }
  if (!result.applied) {
    if (result.duplicate && Array.isArray(event.feed) && event.feed.length > 0) {
      renderLiveFeed(store.getFeed())
    }
    return
  }
  renderHud()
  renderSidebar()
  if (result.reset) {
    syncView()
    renderLiveFeed([])
    showToast('管理员已重置全部世界', 3200)
    return
  }
  renderBoard()
  renderRoleBanner()
  renderOnlinePanel()
  if (Array.isArray(event.feed) && event.feed.length > 0) renderLiveFeed(store.getFeed())
  if (leaderboardOpen) loadLeaderboard()
}

function handleRealtimePresence(payload) {
  if (!store.applyPresence(payload)) return
  const online = Array.isArray(payload.online) ? payload.online : []
  presenceState = { total: online.length, online }
  renderOnlinePanel()
  renderHud()
  if (leaderboardOpen && Array.isArray(payload.leaderboard)) {
    renderLeaderboard({ list: payload.leaderboard })
  }
}

function startRealtime() {
  if (eventStream) return
  eventStream = createEventStream({
    url: '/api/events',
    heartbeatTimeoutMs: 45000,
    handlers: {
      snapshot: handleRealtimeSnapshot,
      delta: handleRealtimeDelta,
      presence: handleRealtimePresence,
      onOpen: () => {
        realtimeStatus = 'open'
        // A reconnect needs a fresh snapshot to recover anything missed.
        if (realtimeOpened) realignRealtime()
        realtimeOpened = true
      },
      onError: () => {
        realtimeStatus = 'reconnecting'
      },
      onStatus: (status) => {
        realtimeStatus = status
      },
    },
  })
  eventStream.start()
}

function setupLiveFeedPanel() {
  liveFeedToggle.addEventListener('click', () => {
    feedCollapsed = !feedCollapsed
    liveFeed.classList.toggle('is-collapsed', feedCollapsed)
    liveFeedToggle.textContent = feedCollapsed ? '展开' : '收起'
    liveFeedToggle.setAttribute('aria-expanded', String(!feedCollapsed))
  })
  liveFeedList.addEventListener('scroll', () => {
    const nearBottom =
      liveFeedList.scrollHeight - liveFeedList.scrollTop - liveFeedList.clientHeight < 60
    feedFollow = nearBottom
  })
  // Keep panel gestures (wheel / touch) from reaching the map canvases.
  for (const type of ['wheel', 'pointerdown', 'touchstart', 'mousedown']) {
    liveFeed.addEventListener(type, (event) => event.stopPropagation(), { passive: true })
  }
}

async function refreshPresence() {
  try {
    const data = await store.refreshPresence()
    if (!data) return
    presenceState = {
      total: Number(data.total) || 0,
      online: Array.isArray(data.online) ? data.online : [],
    }
    renderOnlinePanel()
  } catch (error) {
    // Presence is informative only; keep the last list when the network fails.
  }
}

async function sendHeartbeat() {
  if (!store) return
  if (!authState.user) {
    refreshPresence()
    return
  }
  const result = await store.heartbeat()
  if (result) refreshPresence()
}

async function pollRegion() {
  if (!store || store.getView().name !== VIEW.REGION) return
  const before = store.getRole()
  try {
    const updated = await store.refreshCurrentGame()
    if (!updated) return
    renderBoard()
    renderHud()
    renderRoleBanner()
    if (before === 'spectator' && store.getRole() === 'operator') {
      showToast('操作者已离开，你现在可以接力操作', 3200)
    }
  } catch (error) {
    // Keep the current board if this poll fails.
  }
}

function sendLeaveBeacon() {
  if (!store) return
  const body = JSON.stringify({ clientId })
  try {
    if (typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon('/api/presence/leave', new Blob([body], { type: 'application/json' }))
      return
    }
  } catch (error) {
    // Fall back to a normal request below.
  }
  store.leavePresence()
}

function startPresenceTimers() {
  refreshPresence()
  sendHeartbeat()
  // SSE carries live presence; this slower poll is only a fallback.
  setInterval(refreshPresence, 15000)
  setInterval(sendHeartbeat, 5000)
  setInterval(pollRegion, 15000)
  window.addEventListener('pagehide', sendLeaveBeacon)
}

async function watchPlayer(region) {
  if (!region) return
  const view = store.getView()
  if (
    view.name === VIEW.REGION &&
    view.isoA2 === region.isoA2 &&
    view.regionId === region.regionId
  ) {
    renderRoleBanner()
    return
  }
  const entered = await store.goRegion(region.isoA2, region.regionId)
  if (!entered) {
    showToast('无法定位该玩家所在区域')
    return
  }
  syncView()
}

/* ---------- score, leaderboard, honour, landmarks and memory ---------- */

function countryNameOf(isoA2) {
  const country = store.countries.find((item) => item.isoA2 === isoA2)
  return country ? country.zhName : isoA2
}

function countryFlag(isoA2) {
  const code = String(isoA2 || '').toUpperCase()
  if (!/^[A-Z]{2}$/.test(code)) return ''
  return String.fromCodePoint(...[...code].map((char) => 0x1f1e6 + char.charCodeAt(0) - 65))
}

function countryEggOf(isoA2) {
  const text = COUNTRY_EGGS[isoA2] || '这片土地记住了新的脚步。'
  return `${countryFlag(isoA2)} ${countryNameOf(isoA2)} · ${text}`
}

// One avatar per (country, player): keep only that player's latest conquest so
// a single country never stacks duplicates on the globe.
function collectConquests() {
  return dedupeConquests(store.getWorldRegions() || {})
}

function medalClass(rank) {
  if (rank === 1) return ' is-gold'
  if (rank === 2) return ' is-silver'
  if (rank === 3) return ' is-bronze'
  return ''
}

function buildLeaderboardRow(entry) {
  const row = document.createElement('div')
  row.className = `leaderboard-row${entry.isMe ? ' is-me' : ''}`
  row.tabIndex = 0

  const rank = span('leaderboard-rank', entry.rank <= 3 ? String(entry.rank) : `#${entry.rank}`)
  if (entry.rank <= 3) rank.classList.add('is-medal')
  rank.classList.add(medalClass(entry.rank).trim())
  row.append(rank)

  row.append(avatarNode({ name: entry.name, avatarUrl: entry.avatarUrl }, 'leaderboard-avatar'))

  const copy = document.createElement('div')
  copy.className = 'leaderboard-copy'
  const nameRow = document.createElement('div')
  nameRow.className = 'leaderboard-name'
  if (entry.online) nameRow.append(span('online-dot'))
  nameRow.append(span('', entry.name || '玩家'))
  if (entry.isMe) nameRow.append(span('leaderboard-tag', '我'))
  copy.append(nameRow)
  copy.append(span('leaderboard-meta', `有效揭格 ${entry.reveals || 0} · 踩雷 ${entry.hits || 0}`))
  row.append(copy)

  const score = document.createElement('div')
  score.className = 'leaderboard-score'
  score.textContent = String(entry.score || 0)
  score.append(span('', '积分'))
  row.append(score)

  row.addEventListener('click', () => {
    closeLeaderboard()
    openProfile(entry.openId)
  })
  return row
}

function renderLeaderboard(data) {
  const list = data && Array.isArray(data.list) ? data.list : []
  leaderboardEmpty.hidden = list.length > 0
  leaderboardEmpty.textContent = '还没有玩家上榜，先去揭开一片陆地吧'
  leaderboardList.replaceChildren(...list.map(buildLeaderboardRow))
}

async function loadLeaderboard() {
  try {
    const data = await store.fetchLeaderboard()
    renderLeaderboard(data)
  } catch (error) {
    leaderboardEmpty.hidden = false
    leaderboardEmpty.textContent = '排行榜加载失败，请稍后重试'
    leaderboardList.replaceChildren()
  }
}

function openLeaderboard() {
  leaderboardOpen = true
  leaderboardGate.hidden = false
  leaderboardEmpty.hidden = true
  leaderboardList.replaceChildren(span('profile-loading', '加载中…'))
  loadLeaderboard()
}

function closeLeaderboard() {
  leaderboardOpen = false
  leaderboardGate.hidden = true
}

function canLeaveMemory(snapshot) {
  if (!snapshot || snapshot.status !== GAME_STATUS.WON) return false
  const me = store.getPlayer()
  if (!me) return false
  if (store.getRole() === 'spectator') return false
  for (const entry of Object.values(snapshot.operators || {})) {
    if (!entry || entry.playerId !== me.openId) continue
    if (entry.action === 'reveal' || entry.action === 'chord') return true
  }
  return false
}

function renderRegionExtras(snapshot) {
  if (!snapshot) {
    regionStrip.hidden = true
    return
  }
  const conqueror = snapshot.conqueror
  const memory = snapshot.memory
  const canLeave = canLeaveMemory(snapshot)
  regionStrip.hidden = !conqueror && !memory && !canLeave

  const honour = []
  if (conqueror) {
    honour.push(avatarNode({ name: conqueror.name, avatarUrl: conqueror.avatarUrl }, 'honour-avatar'))
    const copy = document.createElement('span')
    const strong = document.createElement('strong')
    strong.textContent = conqueror.name || '玩家'
    copy.append(strong)
    const suffix = conqueror.inferred ? '（按有效揭格补齐）' : ''
    copy.append(document.createTextNode(` 征服了这里 · ${formatRelative(conqueror.at)}${suffix}`))
    honour.push(copy)
  } else {
    honour.push(span('', '尚未有人征服这片区域'))
  }
  regionHonour.replaceChildren(...honour)

  if (memory) {
    regionMemory.textContent = `记忆 · ${memory.title} — ${memory.body || '（无正文）'} · 作者 ${memory.name || '玩家'}`
  } else {
    regionMemory.textContent = canLeave ? '完成区域后可留下你的地区记忆' : '还没有地区记忆'
  }
  openMemoryButton.hidden = !canLeave
}

function showCelebration(snapshot) {
  if (!snapshot) return
  const view = store.getView()
  const label = regionLabelOf({ isoA2: view.isoA2, regionId: view.regionId })
  const conqueror = snapshot.conqueror
  celebrateTitle.textContent = `${label} 已被征服`
  celebrateCopy.textContent = conqueror
    ? `${conqueror.name || '玩家'} 完成了最后一格。`
    : '这片区域完成了。'
  celebrateEgg.textContent = countryEggOf(view.isoA2)
  celebrateGate.hidden = false
}

function showNextLandmark() {
  if (!landmarkGate.hidden) return
  const landmark = landmarkQueue.shift()
  if (!landmark) return
  landmarkBadge.textContent = landmark.badge || '地标'
  landmarkName.textContent = landmark.name || '无名地标'
  landmarkDesc.textContent = landmark.description || ''
  landmarkSource.textContent = landmark.source ? `来源：${landmark.source}` : ''
  landmarkGate.hidden = false
}

function closeLandmark() {
  landmarkGate.hidden = true
  showNextLandmark()
}

function resetMemoryForm(snapshot) {
  const view = store.getView()
  memoryContext = { isoA2: view.isoA2, regionId: view.regionId }
  memoryTitle.value = ''
  memoryBodyInput.value = ''
  memoryBadge.value = ''
  memoryLng.value = ''
  memoryLat.value = ''
  memoryCellInput.value = ''
  memoryAnchorMode.value = 'cell'
  memoryCellField.hidden = false
  memoryCoordField.hidden = true
  memoryPickButton.hidden = false
  memoryNote.hidden = true
  memoryHint.textContent = snapshot && snapshot.memory
    ? `已有记忆「${snapshot.memory.title}」，保存后将替换旧记忆，预制地标保留。`
    : '每个区域只保留一条玩家记忆，新建会替换旧记忆，预制地标保留。'
}

function openMemoryEditor() {
  const snapshot = store.getSnapshot()
  if (!snapshot || !canLeaveMemory(snapshot)) {
    showToast('完成区域且参与扫雷后才能留痕')
    return
  }
  resetMemoryForm(snapshot)
  memoryGate.hidden = false
  memoryTitle.focus()
}

function closeMemoryEditor() {
  memoryGate.hidden = true
  pickMemoryCell = false
}

function memoryErrorText(error) {
  const reason = (error && (error.reason || error.message)) || ''
  if (reason === 'region-not-finished') return '区域完成后才能留痕'
  if (reason === 'not-participant') return '只有参与扫雷的玩家可以留痕'
  if (reason === 'not-operator') return '当前有其他玩家正在操作该区域'
  if (reason === 'not-your-cell') return '只能选择我自己揭开的格子'
  if (reason === 'invalid-memory-cell') return '经纬度需吸附到有效陆地格子'
  if (reason === 'invalid-memory') return '标题、正文或徽章超出字数限制'
  return '保存失败，请重试'
}

async function submitMemory(event) {
  event.preventDefault()
  if (!memoryContext) return
  const title = memoryTitle.value.trim()
  const body = memoryBodyInput.value.trim()
  const badge = memoryBadge.value.trim()
  memoryNote.hidden = true
  if (!title) {
    memoryNote.textContent = '标题不能为空'
    memoryNote.hidden = false
    return
  }
  if (Array.from(title).length > 36 || Array.from(body).length > 240 || Array.from(badge).length > 12) {
    memoryNote.textContent = '标题最多 36 字，正文最多 240 字，徽章最多 12 字'
    memoryNote.hidden = false
    return
  }
  const payload = {
    isoA2: memoryContext.isoA2,
    regionId: memoryContext.regionId,
    title,
    body,
    badge,
  }
  if (memoryAnchorMode.value === 'coord') {
    const lng = Number(memoryLng.value)
    const lat = Number(memoryLat.value)
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
      memoryNote.textContent = '请输入有效的经纬度'
      memoryNote.hidden = false
      return
    }
    payload.lng = lng
    payload.lat = lat
  } else {
    const cellIndex = Number(memoryCellInput.value)
    if (!Number.isInteger(cellIndex) || cellIndex < 0) {
      memoryNote.textContent = '请选择或输入一个我揭开的格子'
      memoryNote.hidden = false
      return
    }
    payload.cellIndex = cellIndex
  }
  const submit = document.querySelector('#memory-submit')
  if (submit) submit.disabled = true
  try {
    await store.saveMemory(payload)
    closeMemoryEditor()
    showToast('地区记忆已保存')
    renderBoard()
  } catch (error) {
    memoryNote.textContent = memoryErrorText(error)
    memoryNote.hidden = false
  } finally {
    if (submit) submit.disabled = false
  }
}

/* ---------- profile modal ---------- */

function closeProfile() {
  profileOpenId = ''
  profileGate.hidden = true
  profileBody.replaceChildren()
}

async function openProfile(openId) {
  if (!openId) return
  profileOpenId = openId
  profileGate.hidden = false
  profileBody.replaceChildren(span('profile-loading', '加载中…'))
  try {
    const profile = await store.fetchProfile(openId)
    if (profileOpenId !== openId) return
    if (!profile) throw new Error('not-found')
    renderProfile(profile)
  } catch (error) {
    if (profileOpenId !== openId) return
    profileBody.replaceChildren(span('profile-loading', '无法加载该玩家信息'))
  }
}

function buildProfileStat(label, value) {
  const stat = document.createElement('div')
  stat.className = 'profile-stat'
  stat.append(span('profile-stat-value', value))
  stat.append(span('profile-stat-label', label))
  return stat
}

function buildProfileEditor(profile) {
  const draft = { name: profile.name || '', avatarUrl: profile.avatarUrl || '' }
  const editor = document.createElement('div')
  editor.className = 'profile-editor'

  const avatarBox = document.createElement('div')
  avatarBox.className = 'profile-editor-avatar'
  avatarBox.append(avatarNode({ ...profile, avatarUrl: draft.avatarUrl }, 'profile-avatar'))

  const avatarPick = document.createElement('label')
  avatarPick.className = 'profile-avatar-pick'
  avatarPick.textContent = '更换头像'
  const fileInput = document.createElement('input')
  fileInput.type = 'file'
  fileInput.accept = 'image/png,image/jpeg,image/webp'
  fileInput.hidden = true
  avatarPick.append(fileInput)
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0]
    fileInput.value = ''
    if (!file) return
    try {
      draft.avatarUrl = await readAvatarFile(file)
      avatarBox.replaceChildren(
        avatarNode({ name: draft.name, avatarUrl: draft.avatarUrl }, 'profile-avatar'),
      )
    } catch (error) {
      showToast(error && error.message === 'too-large' ? '图片不能超过 5MB' : '头像处理失败，请换一张图片')
    }
  })

  const picture = document.createElement('div')
  picture.className = 'profile-editor-picture'
  picture.append(avatarBox, avatarPick)

  const nameField = document.createElement('label')
  nameField.className = 'profile-editor-field'
  nameField.append(span('profile-editor-label', '昵称'))
  const nameInput = document.createElement('input')
  nameInput.type = 'text'
  nameInput.className = 'profile-editor-input'
  nameInput.maxLength = 24
  nameInput.placeholder = '1-24 个字符'
  nameInput.value = draft.name
  nameInput.addEventListener('input', () => {
    draft.name = nameInput.value
  })
  nameField.append(nameInput)

  const save = document.createElement('button')
  save.type = 'button'
  save.className = 'button primary profile-editor-save'
  save.textContent = '保存修改'
  save.addEventListener('click', () => handleProfileSave(draft, save))

  const hint = document.createElement('p')
  hint.className = 'profile-editor-hint'
  hint.textContent = '头像支持 JPG / PNG / WebP，保存时自动裁剪为方形。'

  editor.append(picture, nameField, save, hint)
  return editor
}

async function handleProfileSave(draft, button) {
  const name = draft.name.trim()
  if (!name) {
    showToast('昵称不能为空')
    return
  }
  button.disabled = true
  button.textContent = '保存中…'
  try {
    const updated = await store.updateProfile({ name, avatarUrl: draft.avatarUrl })
    if (!updated) throw new Error('save-failed')
    await refreshAuth()
    await refreshPresence()
    showToast('资料已保存')
    await openProfile(updated.openId)
  } catch (error) {
    showToast('保存失败，请重试')
  } finally {
    button.disabled = false
    button.textContent = '保存修改'
  }
}

function renderProfile(profile) {
  const isMe = Boolean(profile.isMe)
  const nodes = []

  const head = document.createElement('div')
  head.className = 'profile-head'
  head.append(avatarNode(profile, 'profile-avatar'))
  const who = document.createElement('div')
  who.className = 'profile-who'
  const nameRow = document.createElement('div')
  nameRow.className = 'profile-name-row'
  nameRow.append(span('profile-name', profile.name || '玩家'))
  if (isMe) nameRow.append(span('online-tag', '我'))
  if (profile.isAdmin) nameRow.append(span('online-tag is-admin', '管理员'))
  who.append(nameRow)
  who.append(span('profile-sub', `第 ${profile.rank || '—'} 名 · 积分 ${profile.score || 0}`))
  if (isMe && profile.email) who.append(span('profile-sub', profile.email))
  head.append(who)
  nodes.push(head)

  if (isMe) nodes.push(buildProfileEditor(profile))

  if (profile.limited) {
    const note = document.createElement('p')
    note.className = 'profile-note'
    note.textContent = '该玩家关闭了公开个人信息页，仅显示基本身份、名次和积分。'
    nodes.push(note)
    profileBody.replaceChildren(...nodes)
    return
  }

  const regions = Array.isArray(profile.regions) ? profile.regions : []
  const contributions = regions.reduce(
    (sum, region) => sum + (Number(region.contributions) || 0),
    0,
  )
  const stats = document.createElement('div')
  stats.className = 'profile-stats'
  stats.append(buildProfileStat('名次', profile.rank ? `#${profile.rank}` : '—'))
  stats.append(buildProfileStat('积分', String(profile.score || 0)))
  stats.append(buildProfileStat('有效揭格', String(profile.reveals || 0)))
  stats.append(buildProfileStat('踩雷次数', String(profile.hits || 0)))
  stats.append(buildProfileStat('参与区域', String(regions.length)))
  stats.append(buildProfileStat('个人贡献', String(contributions)))
  nodes.push(stats)

  const regionTitle = document.createElement('h3')
  regionTitle.className = 'profile-section-title'
  regionTitle.textContent = '参与区域'
  nodes.push(regionTitle)

  if (regions.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'profile-empty'
    empty.textContent = '还没有扫雷记录'
    nodes.push(empty)
  } else {
    const list = document.createElement('div')
    list.className = 'profile-regions'
    for (const region of regions) {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'profile-region'
      row.dataset.iso = region.isoA2
      row.dataset.region = region.regionId
      const copy = document.createElement('span')
      copy.className = 'profile-region-copy'
      copy.append(span('profile-region-title', regionLabelOf(region)))
      copy.append(
        span(
          'profile-region-meta',
          `${region.revealedPct || 0}% 已完成 · 贡献 ${region.contributions || 0}`,
        ),
      )
      row.append(copy)
      row.append(span('profile-region-time', formatRelative(region.lastAt)))
      list.append(row)
    }
    nodes.push(list)
  }

  if (isMe) {
    const setting = document.createElement('label')
    setting.className = 'profile-setting'
    const toggle = document.createElement('input')
    toggle.type = 'checkbox'
    toggle.checked = profile.publicProfile !== false
    toggle.addEventListener('change', () => handlePrivacyToggle(toggle))
    const copy = document.createElement('span')
    copy.className = 'profile-setting-copy'
    copy.append(span('profile-setting-title', '公开个人信息页面'))
    copy.append(
      span('profile-setting-hint', '关闭后其他玩家只能看到基本身份、名次和积分'),
    )
    setting.append(toggle, copy)
    nodes.push(setting)
  }

  profileBody.replaceChildren(...nodes)
}

async function handlePrivacyToggle(toggle) {
  const desired = toggle.checked
  toggle.disabled = true
  let updated = null
  try {
    updated = await store.updatePrivacy(desired)
  } catch (error) {
    updated = null
  }
  toggle.disabled = false
  if (!updated) {
    toggle.checked = !desired
    showToast('设置未保存，请重试')
    return
  }
  toggle.checked = updated.publicProfile !== false
  showToast(updated.publicProfile === false ? '个人信息页已隐藏' : '个人信息页已公开')
}

/* ---------- navigation ---------- */

function stopSolarMode() {
  if (!solarActive) return
  solarActive = false
  solar.stop()
  solarToggle.textContent = '太阳系'
  solarToggle.classList.remove('is-active')
}

function enterSolar() {
  if (!store) return
  if (store.getView().name !== VIEW.GLOBE) goGlobe()
  if (solarActive) return
  solarActive = true
  mapCanvas.hidden = false
  boardCanvas.hidden = true
  boardTools.hidden = true
  viewHint.hidden = false
  viewHint.textContent = '拖动平移 · 滚轮缩放 · 点击地球返回'
  lightToggle.hidden = true
  solarToggle.textContent = '回到地球'
  solarToggle.classList.add('is-active')
  hoverIso = null
  hoverCode = null
  mapCanvas.classList.remove('is-pointing')
  solar.start()
}

function exitSolar() {
  if (!solarActive) return
  stopSolarMode()
  syncView()
  renderMap()
}

function renderMap() {
  if (solarActive) {
    solar.draw()
    updateMapStatus()
    return
  }
  const view = store.getView()
  if (view.name === VIEW.GLOBE) {
    globe.render({ hoverIso, conquests: collectConquests() })
  } else if (view.name === VIEW.COUNTRY) {
    country.render({ hoverCode })
  }
  updateMapStatus()
}

function renderBoard() {
  const snapshot = store.getSnapshot()
  if (!snapshot) return
  renderer.render(snapshot, {
    hover: hoverCell,
    flagMode,
    outlines: store.getOutlineCells(),
    imagery: true,
  })
  renderRegionExtras(snapshot)
  renderRegionImagery()
  updateMapStatus()
  const state = camera.getState()
  zoomResetButton.textContent = `${Math.round(state.zoomPercent)}%`
}

function renderActiveView() {
  if (store.getView().name === VIEW.REGION) renderBoard()
  else renderMap()
}

// Frames the region's own land cells instead of the whole shared grid.
function focusBoardOnRegion() {
  const bounds = store.getMaskBounds()
  if (!bounds) return
  const state = camera.getState()
  const { viewportWidth: width, viewportHeight: height } = state
  if (!width || !height) return
  const padding = Math.min(48, width * 0.08)
  const cols = bounds.maxCol - bounds.minCol + 1
  const rows = bounds.maxRow - bounds.minRow + 1
  const fitScale = Math.min(
    (width - padding * 2) / (cols * BASE_CELL_SIZE),
    (height - padding * 2) / (rows * BASE_CELL_SIZE),
  )
  const scale = Math.max(fitScale, MIN_FIT_CELL_PX / BASE_CELL_SIZE)
  const centerCol = (bounds.minCol + bounds.maxCol + 1) / 2
  const centerRow = (bounds.minRow + bounds.maxRow + 1) / 2
  camera.setView({
    scale,
    offsetX: width / 2 - centerCol * BASE_CELL_SIZE * scale,
    offsetY: height / 2 - centerRow * BASE_CELL_SIZE * scale,
  })
}

function updateFlagButton() {
  flagModeButton.setAttribute('aria-pressed', String(flagMode))
  flagModeButton.classList.toggle('is-active', flagMode)
  boardCanvas.classList.toggle('is-flag-mode', flagMode)
}

function syncView() {
  stopSolarMode()
  const view = store.getView()
  const isRegion = view.name === VIEW.REGION

  renderer.cancelAnimation()
  mapCanvas.hidden = false
  boardCanvas.hidden = !isRegion
  boardTools.hidden = !isRegion
  viewHint.hidden = isRegion
  resetTileStatus()
  syncLightToggle()
  syncAdminTools()

  if (view.name === VIEW.COUNTRY) {
    country.setData({
      provinces: store.getCountryOutlines(),
      regions: store.regionsOf(view.isoA2),
    })
  } else if (view.name === VIEW.GLOBE) {
    viewHint.textContent = HINT_TEXT[VIEW.GLOBE]
  }

  if (isRegion) {
    hoverCell = null
    lastTap = null
    flagMode = false
    updateFlagButton()
    camera.resetView()
    const snapshot = store.getSnapshot()
    if (snapshot) seedInput.value = snapshot.seed
    const tag = `${view.isoA2}:${view.regionId}`
    if (tag !== currentRegionTag) {
      currentRegionTag = tag
      discoveredLandmarks.clear()
      landmarkQueue.length = 0
      if (snapshot && Array.isArray(snapshot.landmarks)) {
        for (const landmark of snapshot.landmarks) {
          if (landmark && landmark.discovered) discoveredLandmarks.add(landmark.id)
        }
      }
    }
    lastRegionStatus = snapshot ? snapshot.status : ''
  } else {
    currentRegionTag = ''
    lastRegionStatus = ''
    regionStrip.hidden = true
    hoverCode = null
    if (view.name === VIEW.COUNTRY) viewHint.textContent = HINT_TEXT[VIEW.COUNTRY]
  }

  renderBreadcrumb()
  renderHud()
  renderSidebar()
  renderRoleBanner()
  renderOnlinePanel()
  renderActiveView()
  if (isRegion) {
    focusBoardOnRegion()
    renderBoard()
  }
}

function goGlobe() {
  store.goGlobe()
  hoverIso = null
  hoverCode = null
  syncView()
}

async function goCountry(isoA2) {
  const info = store.countries.find((item) => item.isoA2 === isoA2)
  if (!info || !info.isPlayable || !(await store.goCountry(isoA2))) {
    showToast('该国家暂未开放雷区')
    return
  }
  hoverIso = null
  hoverCode = null
  syncView()
}

async function goRegion(isoA2, regionId) {
  if (!(await store.goRegion(isoA2, regionId))) {
    showToast('该区域暂未开放')
    return
  }
  syncView()
}

function goBack() {
  if (store.getView().name === VIEW.GLOBE) return
  store.goBack()
  hoverCode = null
  syncView()
}

/* ---------- board interaction ---------- */

function afterBoardAction(result, cell) {
  const snapshot = store.getSnapshot()
  renderBoard()
  renderHud()
  renderSidebar()
  if (result && result.hitMine && cell && snapshot) {
    renderer.playExplosion(cell.row * snapshot.cols + cell.col)
    sound.hit()
  } else if (result && Array.isArray(result.cells) && result.cells.length > 0) {
    renderer.playReveal(result.cells)
    sound.reveal()
  }
  if (!result) return
  if (leaderboardOpen) loadLeaderboard()
  const status = snapshot ? snapshot.status : ''
  const wasWon = lastRegionStatus === GAME_STATUS.WON
  lastRegionStatus = status
  if (!wasWon && status === GAME_STATUS.WON) {
    sound.conquer()
    showCelebration(snapshot)
  }
  if (snapshot && Array.isArray(snapshot.landmarks)) {
    const fresh = []
    for (const landmark of snapshot.landmarks) {
      if (!landmark || !landmark.discovered || discoveredLandmarks.has(landmark.id)) continue
      discoveredLandmarks.add(landmark.id)
      fresh.push(landmark)
    }
    if (fresh.length > 0) {
      landmarkQueue.push(...fresh)
      showNextLandmark()
    }
  }
}

function showActionFailure(reason) {
  if (reason === 'ocean') showToast('这里是海洋，不能操作')
  else if (reason === 'finished') showToast('本局已经结束')
  else if (reason === 'flagged') showToast('该格已插旗')
  else if (reason === 'already-revealed') return
  else if (reason === 'login-required') showAuthGate()
  else if (reason === 'not-operator') {
    const operator = store.getOperator()
    showToast(
      operator ? `${operator.name || '其他玩家'} 正在操作，你当前为观战只读` : '你当前为观战只读',
    )
  } else showToast('操作未生效，请重试')
}

async function runAction(action, cell) {
  if (actionPending) return
  if (!authState.user) {
    showAuthGate()
    return
  }
  if (store.getRole() === 'spectator') {
    showActionFailure('not-operator')
    return
  }
  actionPending = true
  try {
    const result = await store[action](cell.row, cell.col)
    if (!result) return
    if (result.authRequired) {
      await handleAuthExpired()
      return
    }
    if (!result.ok) {
      showActionFailure(result.reason)
      return
    }
    afterBoardAction(action === 'flag' ? null : result, cell)
  } finally {
    actionPending = false
  }
}

function handleReveal(cell) {
  return runAction('reveal', cell)
}

function handleChord(cell) {
  return runAction('chord', cell)
}

async function handleFlag(cell) {
  lastTap = null
  if (actionPending) return
  if (!authState.user) {
    showAuthGate()
    return
  }
  if (store.getRole() === 'spectator') {
    showActionFailure('not-operator')
    return
  }
  const token = store.beginOptimisticFlag(cell.row, cell.col)
  if (!token) return
  renderBoard()
  actionPending = true
  try {
    const result = await store.flag(cell.row, cell.col)
    if (!result || result.authRequired) {
      store.rollbackOptimisticFlag(token)
      renderBoard()
      if (result && result.authRequired) await handleAuthExpired()
      return
    }
    if (!result.ok) {
      store.rollbackOptimisticFlag(token)
      renderBoard()
      showActionFailure(result.reason)
      return
    }
    sound.flag()
    afterBoardAction(null, cell)
  } finally {
    actionPending = false
  }
}

function handleTap(cell) {
  const snapshot = store.getSnapshot()
  if (!snapshot) return
  const index = cell.row * snapshot.cols + cell.col
  const now = performance.now()

  if (pickMemoryCell) {
    const me = store.getPlayer()
    const owner = snapshot.operators ? snapshot.operators[index] : null
    const mine = Boolean(
      me &&
        owner &&
        owner.playerId === me.openId &&
        (owner.action === 'reveal' || owner.action === 'chord') &&
        snapshot.revealed[index] === 1,
    )
    if (!mine) {
      showToast('只能选择我自己揭开的格子')
      return
    }
    pickMemoryCell = false
    memoryCellInput.value = String(index)
    memoryGate.hidden = false
    return
  }

  if (
    !flagMode &&
    lastTap &&
    lastTap.index === index &&
    now - lastTap.time <= DOUBLE_TAP_MS &&
    lastTap.wasRevealed
  ) {
    lastTap = null
    handleChord(cell)
    return
  }

  if (flagMode) {
    lastTap = null
    handleFlag(cell)
    return
  }

  lastTap = {
    index,
    time: now,
    wasRevealed: snapshot.revealed[index] === 1,
  }
  handleReveal(cell)
}

async function startNewGame(seed) {
  if (!isAdmin()) {
    showToast('仅管理员可以重置区域', 3000)
    return
  }
  const result = await store.resetGame(seed)
  if (!result || !result.ok) {
    if (result && result.authRequired) {
      await handleAuthExpired()
      return
    }
    showToast(result && result.status === 403 ? '仅管理员可以重置区域' : '重置失败，请重试')
    return
  }
  renderer.cancelAnimation()
  hoverCell = null
  lastTap = null
  const snapshot = store.getSnapshot()
  if (snapshot) seedInput.value = snapshot.seed
  afterBoardAction()
  focusBoardOnRegion()
  renderBoard()
  showToast('新的一局已生成')
}

attachInput(boardCanvas, {
  camera,
  getWheelMode: () => wheelMode,
  onTap: handleTap,
  onFlag: handleFlag,
  onHover: (cell) => {
    hoverCell = cell
    renderBoard()
  },
  onGestureStart: () => {
    hoverCell = null
  },
  onViewChange: renderBoard,
})

/* ---------- map interaction ---------- */

function updateMapHover(event) {
  if (!isMapView() || solarActive) return
  const view = store.getView()
  if (view.name === VIEW.GLOBE) {
    const conquest = globe.hitTestConquest(event.clientX, event.clientY)
    if (conquest) {
      mapCanvas.classList.add('is-pointing')
      if (hoverIso !== null) {
        hoverIso = null
        renderMap()
      }
      return
    }
    const target = globe.hitTest(event.clientX, event.clientY)
    const iso = target ? target.isoA2 : null
    if (iso === hoverIso) return
    hoverIso = iso
    mapCanvas.classList.toggle('is-pointing', Boolean(iso))
    renderMap()
    return
  }
  const target = country.hitTest(event.clientX, event.clientY)
  const code = target && target.playable ? target.isoCode : null
  if (code === hoverCode) return
  hoverCode = code
  mapCanvas.classList.toggle('is-pointing', Boolean(code))
  renderMap()
}

function handleMapPointerDown(event) {
  if (!isMapView() || solarActive) return
  if (event.pointerType === 'mouse' && event.button !== 0) return
  try {
    mapCanvas.setPointerCapture(event.pointerId)
  } catch (error) {
    // Synthetic pointers may not support capture.
  }
  mapDrag = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    lastX: event.clientX,
    lastY: event.clientY,
    moved: false,
    view: store.getView().name,
  }
}

function handleMapPointerMove(event) {
  if (!isMapView() || solarActive) return
  if (!mapDrag || mapDrag.pointerId !== event.pointerId) {
    updateMapHover(event)
    return
  }
  const travelled = Math.hypot(event.clientX - mapDrag.startX, event.clientY - mapDrag.startY)
  if (!mapDrag.moved && travelled > DRAG_THRESHOLD_PX) {
    mapDrag.moved = true
    mapCanvas.classList.add('is-dragging')
    hoverIso = null
  }
  if (mapDrag.moved && mapDrag.view === VIEW.GLOBE) {
    const deltaX = event.clientX - mapDrag.lastX
    const deltaY = event.clientY - mapDrag.lastY
    const sensitivity = globe.getSensitivity()
    globe.rotate(-deltaX * sensitivity, deltaY * sensitivity)
    renderMap()
  }
  mapDrag.lastX = event.clientX
  mapDrag.lastY = event.clientY
}

function handleMapPointerUp(event) {
  if (solarActive) return
  if (!mapDrag || mapDrag.pointerId !== event.pointerId) return
  const gesture = mapDrag
  mapDrag = null
  mapCanvas.classList.remove('is-dragging')
  try {
    mapCanvas.releasePointerCapture(event.pointerId)
  } catch (error) {
    // Ignore release failures for synthetic pointers.
  }
  if (gesture.moved) return

  if (gesture.view === VIEW.GLOBE) {
    const conquest = globe.hitTestConquest(event.clientX, event.clientY)
    if (conquest) {
      openProfile(conquest.openId)
      return
    }
    const target = globe.hitTest(event.clientX, event.clientY)
    if (target) goCountry(target.isoA2)
    return
  }
  const target = country.hitTest(event.clientX, event.clientY)
  if (!target) return
  if (!target.playable) {
    showToast('该区域暂未开放')
    return
  }
  goRegion(store.getView().isoA2, target.regionId)
}

function handleMapPointerLeave() {
  if (solarActive) return
  if (mapDrag) return
  if (hoverIso === null && hoverCode === null) return
  hoverIso = null
  hoverCode = null
  mapCanvas.classList.remove('is-pointing')
  renderMap()
}

mapCanvas.addEventListener('pointerdown', handleMapPointerDown)
mapCanvas.addEventListener('pointermove', handleMapPointerMove)
mapCanvas.addEventListener('pointerup', handleMapPointerUp)
mapCanvas.addEventListener('pointercancel', () => {
  mapDrag = null
  mapCanvas.classList.remove('is-dragging')
})
mapCanvas.addEventListener('pointerleave', handleMapPointerLeave)
mapCanvas.addEventListener('contextmenu', (event) => event.preventDefault())
mapCanvas.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault()
    if (solarActive) return
    if (store.getView().name !== VIEW.GLOBE) return
    globe.zoomBy(Math.exp(-event.deltaY * 0.0015))
    renderMap()
  },
  { passive: false },
)

/* ---------- sidebar + toolbar events ---------- */

countryList.addEventListener('click', (event) => {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  const toggle = target.closest('[data-toggle]')
  if (toggle) {
    const iso = toggle.dataset.toggle
    if (expanded.has(iso)) expanded.delete(iso)
    else expanded.add(iso)
    renderSidebar()
    return
  }
  const regionButton = target.closest('[data-region]')
  if (regionButton) {
    goRegion(regionButton.dataset.iso, regionButton.dataset.region)
    return
  }
  const countryButton = target.closest('[data-iso]')
  if (countryButton) goCountry(countryButton.dataset.iso)
})

searchInput.addEventListener('input', renderSidebar)

onlineList.addEventListener('click', (event) => {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  const watch = target.closest('[data-watch]')
  if (watch) {
    const entry = presenceState.online.find((item) => item.openId === watch.dataset.watch)
    if (entry && entry.region) watchPlayer(entry.region)
    return
  }
  const open = target.closest('[data-open]')
  if (open) openProfile(open.dataset.open)
})

openMyProfileButton.addEventListener('click', () => {
  if (authState.user) openProfile(authState.user.openId)
})

profileClose.addEventListener('click', closeProfile)
profileGate.addEventListener('click', (event) => {
  if (event.target === profileGate) closeProfile()
})
profileBody.addEventListener('click', (event) => {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  const regionButton = target.closest('[data-region]')
  if (!regionButton) return
  closeProfile()
  goRegion(regionButton.dataset.iso, regionButton.dataset.region)
})

openLeaderboardButton.addEventListener('click', openLeaderboard)
leaderboardClose.addEventListener('click', closeLeaderboard)
leaderboardGate.addEventListener('click', (event) => {
  if (event.target === leaderboardGate) closeLeaderboard()
})

landmarkClose.addEventListener('click', closeLandmark)
landmarkGate.addEventListener('click', (event) => {
  if (event.target === landmarkGate) closeLandmark()
})

celebrateClose.addEventListener('click', () => {
  celebrateGate.hidden = true
})
celebrateGate.addEventListener('click', (event) => {
  if (event.target === celebrateGate) celebrateGate.hidden = true
})

openMemoryButton.addEventListener('click', openMemoryEditor)
memoryClose.addEventListener('click', closeMemoryEditor)
memoryGate.addEventListener('click', (event) => {
  if (event.target === memoryGate) closeMemoryEditor()
})
memoryForm.addEventListener('submit', submitMemory)
memoryPickButton.addEventListener('click', () => {
  memoryGate.hidden = true
  pickMemoryCell = true
  showToast('请点击棋盘上我自己揭开的格子')
})
memoryAnchorMode.addEventListener('change', () => {
  const coordinate = memoryAnchorMode.value === 'coord'
  memoryCellField.hidden = coordinate
  memoryCoordField.hidden = !coordinate
  memoryPickButton.hidden = coordinate
})

filterBar.addEventListener('click', (event) => {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  const button = target.closest('[data-filter]')
  if (!button) return
  activeFilter = button.dataset.filter
  for (const item of filterBar.querySelectorAll('[data-filter]')) {
    item.classList.toggle('is-active', item === button)
  }
  renderSidebar()
})

backButton.addEventListener('click', goBack)

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return
  if (!leaderboardGate.hidden) {
    closeLeaderboard()
    return
  }
  if (!landmarkGate.hidden) {
    closeLandmark()
    return
  }
  if (!celebrateGate.hidden) {
    celebrateGate.hidden = true
    return
  }
  if (!memoryGate.hidden) {
    closeMemoryEditor()
    return
  }
  if (pickMemoryCell) {
    pickMemoryCell = false
    memoryGate.hidden = false
    return
  }
  if (!profileGate.hidden) {
    closeProfile()
    return
  }
  if (!authGate.hidden) {
    hideAuthGate()
    return
  }
  goBack()
})

authTabs.addEventListener('click', (event) => {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  const tab = target.closest('[data-mode]')
  if (!tab) return
  setAuthMode(tab.dataset.mode)
  authEmail.focus()
})
authSendCode.addEventListener('click', handleSendCode)
authForm.addEventListener('submit', handleAuthSubmit)
authGateDismiss.addEventListener('click', hideAuthGate)
authGate.addEventListener('click', (event) => {
  if (event.target === authGate) hideAuthGate()
})

newGameButton.addEventListener('click', () => {
  startNewGame(seedInput.value.trim() || undefined)
})

applySeedButton.addEventListener('click', () => {
  startNewGame(seedInput.value.trim() || undefined)
})

seedInput.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return
  startNewGame(seedInput.value.trim() || undefined)
})

zoomInButton.addEventListener('click', () => {
  camera.zoomBy(1.25)
  renderBoard()
})

zoomOutButton.addEventListener('click', () => {
  camera.zoomBy(1 / 1.25)
  renderBoard()
})

zoomResetButton.addEventListener('click', () => {
  focusBoardOnRegion()
  renderBoard()
})

flagModeButton.addEventListener('click', () => {
  flagMode = !flagMode
  lastTap = null
  updateFlagButton()
  renderBoard()
})

wheelModeSelect.value = wheelMode
wheelModeSelect.addEventListener('change', () => {
  wheelMode = wheelModeSelect.value === 'pan' ? 'pan' : 'zoom'
  saveWheelMode(wheelMode)
})

function syncSoundToggle() {
  const enabled = sound.isEnabled()
  soundToggle.classList.toggle('is-active', enabled)
  soundToggle.setAttribute('aria-pressed', String(enabled))
  soundToggle.textContent = enabled ? '音效 · 开' : '音效 · 关'
}

soundToggle.addEventListener('click', () => {
  const next = !sound.isEnabled()
  sound.setEnabled(next)
  saveSoundEnabled(next)
  syncSoundToggle()
})
syncSoundToggle()

/* ---------- boot ---------- */

async function loadJSON(path) {
  const response = await fetch(path, { cache: 'no-cache' })
  if (!response.ok) throw new Error(`${path} -> ${response.status}`)
  return response.json()
}

async function boot() {
  applyAuth(await initAuth())

  const [world, outlineData] = await Promise.all([
    loadJSON('./data/world.json'),
    loadJSON('./data/world-outlines.json'),
  ])

  store = createStore({ world, clientId })
  globe.setData({ countries: store.countries, outlines: outlineData.outlines })

  await store.refreshWorld().catch(() => null)
  await store.restoreLast()
  syncView()
  setupLiveFeedPanel()
  startPresenceTimers()
  startRealtime()

  const resizeObserver = new ResizeObserver(() => {
    renderActiveView()
  })
  resizeObserver.observe(viewport)

  setInterval(() => {
    const view = store.getView()
    if (view.name !== VIEW.REGION) return
    const snapshot = store.getSnapshot()
    if (!snapshot || snapshot.status !== GAME_STATUS.PLAYING) return
    renderHud()
  }, 500)
}

boot().catch((error) => {
  viewHint.hidden = false
  viewHint.textContent = '数据加载失败，请通过本地服务器打开页面'
  showToast('无法加载地图数据', 6000)
  console.error(error)
})

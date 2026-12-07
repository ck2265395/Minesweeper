// Minimal Feishu (Lark) OAuth client. Network access is injected so tests can
// exercise the full redirect/callback flow without calling the real service.

const APP_TOKEN_PATH = '/open-apis/auth/v3/app_access_token/internal'
const USER_TOKEN_PATH = '/open-apis/authen/v1/access_token'
const USER_INFO_PATH = '/open-apis/authen/v1/user_info'
const AUTHORIZE_PATH = '/open-apis/authen/v1/authorize'

function unwrap(json) {
  if (json && typeof json === 'object' && json.data && typeof json.data === 'object') {
    return json.data
  }
  return json
}

export function createFeishuClient({ config, fetchImpl = fetch }) {
  const baseUrl = config.feishu.baseUrl.replace(/\/+$/, '')
  const normalizeUrl = (pathname) => `${baseUrl}${pathname}`

  async function requestJson(url, options) {
    const response = await fetchImpl(url, options)
    const raw = await response.text()
    let json = null
    try {
      json = raw ? JSON.parse(raw) : null
    } catch (error) {
      throw new Error(`Feishu returned non-JSON response (HTTP ${response.status})`)
    }
    if (!response.ok) {
      throw new Error(`Feishu request failed (HTTP ${response.status})`)
    }
    if (!json || (json.code !== undefined && json.code !== 0)) {
      const message = json && (json.msg || json.message) ? json.msg || json.message : 'unknown error'
      throw new Error(`Feishu API error: ${message}`)
    }
    return json
  }

  async function getAppAccessToken() {
    const json = await requestJson(normalizeUrl(APP_TOKEN_PATH), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        app_id: config.feishu.appId,
        app_secret: config.feishu.appSecret,
      }),
    })
    const token = json.app_access_token || unwrap(json).app_access_token
    if (!token) throw new Error('Feishu app_access_token missing')
    return token
  }

  async function exchangeCode(code) {
    const appToken = await getAppAccessToken()
    const json = await requestJson(normalizeUrl(USER_TOKEN_PATH), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Authorization: `Bearer ${appToken}`,
      },
      body: JSON.stringify({ grant_type: 'authorization_code', code }),
    })
    const data = unwrap(json)
    const accessToken = data.access_token || data.user_access_token
    if (!accessToken) throw new Error('Feishu user access token missing')
    return accessToken
  }

  async function fetchUserInfo(userAccessToken) {
    const json = await requestJson(normalizeUrl(USER_INFO_PATH), {
      method: 'GET',
      headers: { Authorization: `Bearer ${userAccessToken}` },
    })
    const data = unwrap(json)
    const openId = data.open_id || data.openId
    if (!openId) throw new Error('Feishu user open_id missing')
    return {
      openId: String(openId),
      unionId: String(data.union_id || data.unionId || ''),
      name: String(data.name || data.en_name || '').trim() || '飞书用户',
      avatarUrl: String(data.avatar_url || data.avatarUrl || ''),
    }
  }

  async function resolveUser(code) {
    const accessToken = await exchangeCode(code)
    return fetchUserInfo(accessToken)
  }

  function authorizeUrl(state) {
    const url = new URL(AUTHORIZE_PATH, baseUrl)
    url.searchParams.set('app_id', config.feishu.appId)
    url.searchParams.set('redirect_uri', config.feishu.redirectUrl)
    url.searchParams.set('state', state)
    return url.toString()
  }

  return { authorizeUrl, exchangeCode, fetchUserInfo, resolveUser }
}

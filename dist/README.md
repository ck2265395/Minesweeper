# 地球扫雷 · 共享世界

原生 ES Modules + Canvas + `node:http` 实现的多人共享扫雷世界。无第三方运行时依赖，Node.js ≥ 22.9。

## 本地运行

```bash
npm start                # 读取 .env（存在时），默认 http://127.0.0.1:7788
npm test                 # node --test，规则 / 协议 / 身份 / 积分 / 特殊格 / 存储恢复
```

首次运行从 `.env.example` 复制 `.env` 并按需填写。未配置 `SESSION_SECRET` 时进程内随机生成，重启后登录态失效；未配置 `ADMIN_EMAILS` 时没有管理员，无法执行「重置全部」。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` / `HOST` | `7788` / `127.0.0.1` | HTTP 监听地址 |
| `AUTH_ENABLED` | `true` | `false` 时所有访客以游客身份游玩 |
| `ADMIN_EMAILS` | 空 | 管理员邮箱，逗号分隔；仅管理员可重置区域与「重置全部」 |
| `EMAIL_DEV_MODE` | `true` | 验证码写入日志并回传浏览器，便于本地注册 |
| `SESSION_SECRET` | 随机 | 会话签名密钥，生产必须配置 |
| `SESSION_TTL_HOURS` | `168` | 会话有效期（7 天滑动） |
| `COOKIE_SECURE` | `false` | HTTPS 部署时设为 `true` |
| `WORLD_STATE_FILE` | `data/world-state.json` | 本地世界存档路径 |
| `REDIS_URL` | 空 | 配置后 Redis 成为共享世界权威存储；留空使用本地文件 |
| `REDIS_PREFIX` | `minesweeper:teaching:` | 教学环境独立前缀 |
| `SHARED_POLL_MS` | `800` | 实例轮询共享事件链间隔 |
| `SHARED_SNAPSHOT_EVERY` | `250` | 每 N 次提交压实一次快照 |
| `INSTANCE_ID` | `host:port:pid` | 写入共享事件的实例标识 |
| `PRESENCE_RENEW_MS` | `5000` | 在线 / 区域资格续约间隔 |
| `PRESENCE_TTL_MS` | `18000` | 无续约回收时间 |
| `SSE_HEARTBEAT_MS` | `15000` | SSE 心跳间隔 |

## 构建产物

```bash
npm run build            # 生成 dist/
npm run start:dist       # 用 dist/ 内的服务与静态资源启动
```

`dist/` 包含 Node 服务（`server/`）、页面与静态资源（`public/`，含完整地图、国旗、地表与夜景纹理）、`package.json` 启动入口、`.env.example`、`BUILD-INFO`（commit / 构建时间 / Node 版本）与 `DEPENDENCIES.txt`（依赖清单）。`dist/data/` 用于运行时存档。

## 共享世界与实时看板

- 动作走 HTTP：`POST /api/actions`、`/api/admin/reset`、`/api/admin/reset-all`、`/api/memory`、`/api/settings/*`。
- `GET /api/events` 为 SSE：首次下发完整快照，之后推送 `delta`（版本化补丁）、`presence`（在线与占用）、`heartbeat`。
- 客户端按 `seq` 合并补丁，缺口或乱序自动重新对齐；`actionId` 保证 HTTP 回包与 SSE 只应用一次。
- `GET /api/feed?limit=` 返回最近扫雷实况（服务端保留 1500 条，单次下发最多 1000 条）。
- Redis 模式：实例间通过 `seq` / `events` / `snapshot` / `lock` 四个键协作；提交前加写锁、校验版本、原子递增后广播，冲突则重新同步。

## 部署提示

- 常驻副本数建议 `min=max=1`，其余机房为 `0`，避免多副本争用同一世界写锁。
- 配置 `REDIS_URL` 与相同的 `REDIS_PREFIX` 后，多实例共享同一世界；`PRESENCE_TTL_MS` 与 `SSE_HEARTBEAT_MS` 可按网络状况调整。
- 反向代理需为 `/api/events` 关闭缓冲并放宽读超时，否则 SSE 会被截断。

# SteamLive

公开的 Steam 促销信息聚合站源码：**特惠排行 · 热卖打折 · 地区低价 · 锁区游戏 · 全区比价 · 汇率换算 · 折扣汇总资讯**。

- 站点示例：<https://steamvault.cn/>
- 纯后端：**零 npm 依赖**（使用 Node.js 内置 `node:http`、`node:sqlite`、`zlib`），跨平台支持 **Windows / Linux / macOS**。
- 前端：原生 HTML/CSS/JS，无构建链、无前端框架依赖，含 3 套主题 × 深/浅明暗模式。
- 数据边界：以**只读消费为主**的方式读取本地 SQLite 读模型库；上游采集器负责定时抓价与预聚合，网站服务本身不抓站、不做请求期汇率换算。
- 声明：非官方价格聚合项目，不提供代购、登录代理或代付。Steam 及游戏相关名称、素材版权归 Valve 及各游戏厂商所有。

## 页面

默认 URL 前缀为 `/steamlive`（可通过 `--base` 或 `STEAMLIVE_BASE` 修改，根路径设 `--base=/`）。

| 路径 | 内容 |
|---|---|
| `/steamlive/` | 特卖轮播、最大折扣、折扣分布、KPI 仪表、季节特卖倒计时、排行榜三列、精选/热卖、免费游戏、即将上线、资讯与地区低价 |
| `/steamlive/deals` | 折扣中心：力度 / 类型 / 价格 / 好评率 / 排序 / 搜索 / 分页（筛选条件写入 URL 可分享） |
| `/steamlive/rank` | 排行榜：在线人数、折扣力度、好评率、史低在售 |
| `/steamlive/region` | 地区总览（内联 SVG 国旗）与跨区价差 |
| `/steamlive/fx` | 汇率换算与报价评估：即期 + Steam 参考双锚点、报价公平性评估、全币种看板 |
| `/steamlive/locked` | 锁区游戏：外区有价列表 + 完整名单（分类 / 类型 / 排序 / 搜索 / 分页） |
| `/steamlive/news` | 折扣汇总帖列表（导语 + 游戏卡片，支持定时发布） |
| `/steamlive/news/<slug>` | 单篇汇总帖（独立链接可分享；未到发布时间或不存在返回 404） |
| `/steamlive/game/<appid>` | 单游戏详情：全区比价、本区价、观测史低（标题由服务端注入） |

## 环境要求与快速开始

- **Node.js >= 22.5**（内置 `node:sqlite` 可用；推荐 22 LTS 及以上）。
- 不需要执行 `npm install`，仓库没有第三方运行时依赖。

```bash
# 1. 克隆后进入目录
git clone https://github.com/steamplus-kit/steamlive-site.git
cd steamlive-site

# 2. 准备读模型数据库（默认位置：项目根目录下 data/steamlive.sqlite）
#    可选主库：项目根目录下 data/hub.sqlite（提供锁区名单/元数据；缺失时锁区功能自动降级）
#    也可复制 .env.example 为 .env 后修改 STEAMLIVE_DB / STEAMLIVE_HUB_DB 指向你的数据库路径
cp .env.example .env

# 3. 启动（Windows / Linux / macOS 通用）
node server.mjs
# 或使用启动脚本：Linux/macOS 用 scripts/start.sh，Windows 用 scripts\start.cmd 或 scripts\start.ps1
```

启动后访问 `http://127.0.0.1:19001/steamlive/`，健康检查为 `http://127.0.0.1:19001/steamlive/health`。

## 配置项（跨平台路径 + 环境变量）

所有路径均使用 Node `path` 解析，**代码与默认配置中没有任何写死的盘符或系统目录**：

- 默认数据目录 `<项目根目录>/data`（由 `lib/config.mjs` 基于项目位置解析，不依赖启动时所在盘符）。
- 优先级：**CLI 参数（`--key=value`）> 操作系统环境变量 > 项目根目录 `.env` > 内置默认值**。
- `.env` 不会覆盖已存在的环境变量；设置 `STEAMLIVE_NO_DOTENV=1` 可关闭 `.env` 读取；`STEAMLIVE_ENV_FILE=<路径>` 可指定其他 env 文件。
- **安全建议**：密钥类配置只写入 `.env` 或环境变量文件，不要通过 CLI 参数传递（命令行参数会被本机 `ps` 等进程列表工具看到）。

| CLI 参数 | 环境变量 | 默认值 | 说明 |
|---|---|---|---|
| `--port` | `STEAMLIVE_PORT` | `19001` | HTTP 监听端口（有效范围 1–65535） |
| `--host` | `STEAMLIVE_HOST` | `127.0.0.1` | 监听地址；仅本机反代时保持 `127.0.0.1` |
| `--base` | `STEAMLIVE_BASE` | `/steamlive` | URL 路径前缀 |
| `--dataDir` | `STEAMLIVE_DATA_DIR` | `<项目目录>/data` | 默认数据目录 |
| `--db` | `STEAMLIVE_DB` | `<dataDir>/steamlive.sqlite` | SteamLive 读模型库路径 |
| `--hub` | `STEAMLIVE_HUB_DB` | `<dataDir>/hub.sqlite` | 可选主库路径（缺失时自动降级） |
| `--log` | `STEAMLIVE_LOG` | 空（仅 stdout） | 追加日志文件路径 |
| `--cacheTtl` | `STEAMLIVE_CACHE_TTL` | `60`（秒） | 内存缓存 TTL |
| `--noWarm` | `STEAMLIVE_NO_WARM` | 关 | 设为 `1` 关闭启动预热 |
| `--pushPort` | `STEAMLIVE_PUSH_PORT` | `19012` | 本机 `steam-price-alert` 服务端口（仅用于只读 RSS 白名单反代） |
| `--pushRssBase` | `STEAMLIVE_PUSH_RSS_BASE` | `https://hub.leansoftx.com/steamlive/price-alert/rss` | 推送入口卡片展示的 RSS 前缀（纯公开 URL，不含 Token） |
| `--telegramBot` | `STEAMLIVE_TELEGRAM_BOT` | 空 | 可选 Telegram Bot 用户名（不含 `@`）；配置后卡片显示直达 `t.me` 深链按钮 |

### 降价订阅入口（steam-price-alert）

- 首页 `/steamlive/`、折扣中心 `/steamlive/deals` 底部与独立页 `/steamlive/price-alert` 均展示「降价订阅提醒」入口卡片（Telegram Bot / RSS / Discord Webhook）。
- `GET <BASE>/price-alert/rss/<name>.xml` 是**严格白名单只读反代**：`<name>` 仅允许 `deals`、`free`、`low` 或 `sub/<32~64位hex>`，代理到本机 `http://127.0.0.1:<STEAMLIVE_PUSH_PORT>/rss/...`（5s 超时，上游异常返回 502 友好 JSON，仅透传 RSS XML，CORS 开放 `*`）。绝不代理 `/api/admin` 或任何非白名单路径。

### API 防护相关环境变量

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `STEAMLIVE_API_TOKEN` | 空（关闭） | 设置后，`/api/*` 需携带 `Authorization: Bearer <token>` 或 `X-API-Key: <token>`（常量时间比较） |
| `STEAMLIVE_API_SECRET` | 空（关闭） | 设置后开启**浏览器短期票据模式**：`/api/*` 需携带有效 `X-API-Ticket`（或有效 API Token） |
| `STEAMLIVE_TICKET_TTL_SEC` | `600` | 短期票据有效期（秒，30–86400） |
| `STEAMLIVE_RATE_LIMIT_RPM` | `0`（关闭） | 每个客户端 IP 每分钟允许的 `/api/*` 请求上限；超限返回 `429` + `Retry-After` |
| `STEAMLIVE_TICKET_RATE_LIMIT_RPM` | `20` | 每个客户端 IP 每分钟最多领取票据次数（防批量刷票） |
| `STEAMLIVE_TRUST_PROXY` | `false` | 设为 `1` 时才采信反向代理传入的 `X-Forwarded-For` 最右一跳 IP |
| `STEAMLIVE_ALLOWED_ORIGINS` | 空 | 额外允许的跨源 Origin 列表（逗号分隔），用于前后端分离域名场景 |
| `STEAMLIVE_HEALTH_DETAIL` | `false` | 设为 `1` 才在 `/health` 中输出内部 `db` 路径（默认不输出任何服务器路径） |

## API 风险分析与防护设计

### 原有裸奔 API 面临的风险

1. **无鉴权可被直接批量抓取**：任何人都能用 `curl` / 脚本无限制遍历 `/api/game/<appid>`、`/api/deals` 等接口拉走整站数据。
2. **把静态 Token 硬编码进前端等于没鉴权**：公开网页如果把同一个固定 Token 写进 JS 或 HTML，攻击者查看源码即可拿走 Token，还会让人误以为做了保护。
3. **限流绕过与误伤**：朴素按 `X-Forwarded-For` 最左值限流会被伪造 Header 绕过；反代后若不区分代理 IP，又会把全部用户算成同一个 IP（如 `127.0.0.1`）一起封禁。
4. **错误与探针信息泄露**：未鉴权的 `/health` 直接返回数据库绝对路径；500 响应返回底层 `e.message`（可能包含 SQL 片段或文件路径），帮助攻击者摸清内部结构。
5. **输入与路径边界问题**：超大 `page` 或 `maxPrice=abc` 会触发 SQLite 整数/浮点绑定异常造成 500；静态目录用字符串 `startsWith` 判断存在同级前缀目录绕过隐患；畸形 URL 编码抛异常。

### 本仓库内置的防护机制

- **模式 A：API Token（适合私有部署或服务端对服务端调用）**
  - 设置 `STEAMLIVE_API_TOKEN` 后，`/api/*` 必须带有效 `Authorization: Bearer` 或 `X-API-Key`；失败返回 `401`，带 `WWW-Authenticate` 且 `no-store`。
  - 页面 HTML **绝不嵌入**该 Token；若既设了 `API_TOKEN` 又设了 `API_SECRET`，持有 Token 的服务端和持有票据的浏览器都可正常访问。
  - 纯 Token 模式下前端静态页面可以打开，但无 Token 时前端拉取数据会失败——因此它面向 API/内网场景，不建议单独裸用于公开网页前端。

- **模式 B：HMAC 短期浏览器票据（公开网站防直抓推荐）**
  - 设置 `STEAMLIVE_API_SECRET`（至少 32 位随机字符串）后：
    - 页面只注入一个标记 `<meta name="sl-auth" content="ticket">`，**不含任何密钥**。
    - 前端统一的 `apiFetch`（`app.js` 暴露 `window.SLApiFetch` 供 `fx.js` 等共用）自动调用 `/api/auth/ticket` 领取票据、缓存至临近过期、为所有同源 `/api/*` 请求附带 `X-API-Ticket`，遇到 `401` 自动强制换票重试一次。
    - 票据格式为 `base64url(payload).base64url(HMAC-SHA256)`，内容包含过期时间与 `HMAC(secret, IP + UA)` 绑定摘要：**过期即失效，换 IP 或换 User-Agent 重放都会 401**，签名用 `crypto.timingSafeEqual` 常量时间比对。
    - `/api/auth/ticket` 接口本身有防护：拒绝 `Sec-Fetch-Site: cross-site`，校验 `Origin` / `Referer` 主机名，要求携带同源 `Sec-Fetch-Site` 或匹配的 `Origin/Referer`（直接裸 `curl` 领票返回 403），并受独立签发频率限制（默认 20 次/分钟/IP）。
    - 票据响应强制 `Cache-Control: no-store`；开启鉴权后业务 API 的 200 响应改为 `private, max-age=60`，避免共享缓存串号。

- **限流与代理信任**：定窗口内存限流器（上限 10000 键自动清理，防伪造源 IP 撑爆内存）；只有 `STEAMLIVE_TRUST_PROXY=1` 时才取 `X-Forwarded-For` **最右一跳**（可信代理追加的真实客户端 IP），默认直接取 socket 对端地址，伪造 XFF 无法绕过。`/health` 不参与业务 API 限流，保证监控探活稳定。

- **信息脱敏与浏览器安全头**：`/health` 默认不回显 `db` 路径；404 统一返回 `{"error":"not_found"}`，500 统一返回 `{"error":"internal_error"}`（内部细节只写服务端日志）；JSON 响应带 `X-Robots-Tag: noindex, nofollow`；所有响应带 `X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN`、`Referrer-Policy`。不设置通配符 CORS，仅在同源或显式 `ALLOWED_ORIGINS` 下允许跨源来源头。

- **输入收敛与路径安全**：所有分页/价格/评分/榜单参数在服务端先做有限性收敛（如 `size ≤ 120`、`limit ≤ 200`、`page ≤ 100000`、非法数值回退默认值），杜绝 `NaN` 或超 64 位偏移量引发的 SQLite 绑定 500；静态文件使用 `path.relative` 做目录包含校验，并只放行白名单静态扩展名（css/js/svg/图片/字体，拒绝 `.json`、数据库、源码等文件）。

> **威胁模型说明（请如实理解）**：模式 B 能有效拦住直接 `curl`、简单脚本抓取、跨站盗刷和票据跨机重放，但只要站点对未登录访客公开浏览器页面，一个运行完整无头浏览器的程序理论上仍能执行前端 JS 领取票据。**若需要更强的抗爬能力**，建议在此基础上叠加 CDN/WAF（如 Cloudflare Bot 防护 / Turnstile、Nginx `limit_req` 或边缘规则）和合理的 `STEAMLIVE_RATE_LIMIT_RPM`，并把 `STEAMLIVE_HOST` 保持为 `127.0.0.1` 只让流量经过反代。

### 公网推荐配置示例（`.env`）

```dotenv
STEAMLIVE_PORT=19001
STEAMLIVE_HOST=127.0.0.1
STEAMLIVE_BASE=/steamlive
STEAMLIVE_DB=/var/lib/steamlive/steamlive.sqlite

# 公开网页：开启短期票据 + 同源校验 + 限流
STEAMLIVE_API_SECRET=请替换为openssl_rand_hex_32生成的随机串
STEAMLIVE_TICKET_TTL_SEC=600
STEAMLIVE_TRUST_PROXY=1
STEAMLIVE_RATE_LIMIT_RPM=120
STEAMLIVE_TICKET_RATE_LIMIT_RPM=20
STEAMLIVE_ALLOWED_ORIGINS=https://example.com
```

生成高强度随机密钥示例：
- Linux/macOS：`openssl rand -hex 32`
- Windows PowerShell：`[guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')`

## HTTP API 一览

以下路径均在 `--base` 前缀下（以默认 `/steamlive` 为例）。开启鉴权后需按上述规则携带凭证。

| 接口 | 说明 |
|---|---|
| `GET /steamlive/health` | 健康探针（`ok`/`ready`/`lastRun`/`counts`/`cache`，不返回文件路径，不参与业务限流） |
| `GET /steamlive/api/auth/ticket` | 票据签发接口（仅票据模式开放；需通过来源头校验） |
| `GET /steamlive/api/meta` | 上次抓取时间、统计、区域表与各区概览 |
| `GET /steamlive/api/home?region=cn` | 首页聚合数据 |
| `GET /steamlive/api/deals` | 折扣列表（参数：`region/minDiscount/genre/maxPrice/minRating/sort/q/page/size`） |
| `GET /steamlive/api/rank` | 榜单（参数：`type=players/discount/rating/low`、`region`、`limit`） |
| `GET /steamlive/api/regions` | 各区在售数量与均价 |
| `GET /steamlive/api/region-lows` | 跨区价差（`base`、`limit`） |
| `GET /steamlive/api/fx` | 抓取阶段写入的汇率快照 |
| `GET /steamlive/api/locked` | 锁区游戏（`priced=1` 只看外区有价，`sort/category/genre/q/page/size`） |
| `GET /steamlive/api/game/<appid>` | 单游戏全区价格与史低 |
| `GET /steamlive/api/news`、`/api/news/<slug>` | 资讯列表与详情（只返回已到 `publish_at` 的帖子） |
| `GET /steamlive/api/search?q=<关键词>&region=cn` | 按中英文名称搜索（最多 20 条） |

## 部署指南（Windows 与 Linux）

### 一、Linux 部署（systemd + Nginx 示例）

仓库提供模板 `deploy/systemd/steamlive.service`（含 `NoNewPrivileges`、`PrivateTmp`、`ProtectSystem=strict` 等基础加固项），也可直接用启动脚本 `scripts/start.sh`。

1. 放置代码与数据库，例如代码在 `/opt/steamlive`，数据在 `/var/lib/steamlive`。
2. 创建受限的环境变量文件 `/etc/steamlive/steamlive.env`：

   ```bash
   sudo mkdir -p /etc/steamlive /var/lib/steamlive
   sudo cp .env.example /etc/steamlive/steamlive.env
   # 编辑 /etc/steamlive/steamlive.env：写入绝对数据库路径与 STEAMLIVE_API_SECRET
   sudo chmod 600 /etc/steamlive/steamlive.env
   ```

   环境文件关键项示例（绝对路径最稳妥）：
   ```dotenv
   STEAMLIVE_PORT=19001
   STEAMLIVE_HOST=127.0.0.1
   STEAMLIVE_BASE=/steamlive
   STEAMLIVE_DB=/var/lib/steamlive/steamlive.sqlite
   STEAMLIVE_HUB_DB=/var/lib/steamlive/hub.sqlite
   STEAMLIVE_API_SECRET=<随机密钥>
   STEAMLIVE_TRUST_PROXY=1
   STEAMLIVE_RATE_LIMIT_RPM=120
   STEAMLIVE_TICKET_RATE_LIMIT_RPM=20
   ```
   同时核对 unit 文件中的 `User=` 与 `ReadWritePaths=` 覆盖你的实际数据目录（若站点需要写入 `post` 表或建索引，运行账户需对数据目录有写权限；若完全由外部采集器写入数据，可收紧为只读权限并调整 `ReadWritePaths`）。

3. 安装并启动服务：
   ```bash
   sudo cp deploy/systemd/steamlive.service /etc/systemd/system/steamlive.service
   # 如 WorkingDirectory / ReadWritePaths 与上面不同，先编辑该 unit 文件
   sudo systemctl daemon-reload
   sudo systemctl enable --now steamlive
   sudo systemctl status steamlive
   curl -s http://127.0.0.1:19001/steamlive/health
   ```
   查看日志：`journalctl -u steamlive -f`。

4. Nginx 反向代理示例（**保留 `/steamlive` 前缀转发**，并正确传递客户端 IP）：

   ```nginx
   location /steamlive/ {
       proxy_pass http://127.0.0.1:19001;  # 不带结尾路径，保留 /steamlive 前缀
       proxy_set_header Host $host;
       proxy_set_header X-Real-IP $remote_addr;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto $scheme;
   }
   ```
   可在 Nginx 层再加一层基础限速（可选）：
   ```nginx
   # http 块：limit_req_zone $binary_remote_addr zone=steamlive_api:10m rate=2r/s;
   # location 内：limit_req zone=steamlive_api burst=30 nodelay;
   ```

5. 每周汇总帖定时任务（crontab 示例，按需调整时间；脚本自带 ISO 周幂等）：
   ```cron
   # 每周日 14:15 自动生成汇总帖（先看计划可加 --dryRun）
   15 14 * * 0 cd /opt/steamlive && /usr/bin/node scripts/weekly-digest.mjs >> /var/log/steamlive-digest.log 2>&1
   ```

### 二、Windows 部署（计划任务 / 启动脚本 + IIS 或 Nginx 反代）

1. **直接启动**：双击或在终端执行 `scripts\start.cmd`，或运行：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start.ps1 --port=19001 --base=/steamlive
   ```
   配置和密钥写在 `<项目目录>\.env`（`lib/config.mjs` 按项目根目录定位 `.env`，不受工作目录影响）。

2. **注册开机自启计划任务**（通用脚本，无写死任务名或目录）：
   ```powershell
   # 管理员 PowerShell 中执行：
   powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\register-task.ps1 `
     -SiteDir "D:\apps\steamlive" `
     -TaskName "SteamLive-App" `
     -DataDir "D:\data\steamlive"
   ```
   - 默认以 `SYSTEM` 账户运行并配置失败后每 1 分钟重试；也可在任务计划程序中改为专用服务账号（注意给该账号授予数据库文件与日志目录权限）。
   - 密钥仍建议放在 `<SiteDir>\.env` 中，脚本只把端口、前缀与数据库非敏感路径写入任务参数；支持 `-WhatIf` 预览。

3. **反向代理**：
   - IIS ARR / URL Rewrite 规则将 `^steamlive(/.*)?$` 转发到 `http://127.0.0.1:19001/{R:0}`（保留前缀），并确保传递 `X-Forwarded-For`；Windows 防火墙无需对外开放 19001，仅允许本机回环访问即可。
   - 若使用 Nginx for Windows，配置与 Linux 段示例相同。

## 数据内容与口径

### 架构与数据流

```
Steam 商店公开接口 / 公开汇率接口
        │
        ▼
外部采集器（定时抓取、跨区比价、人民币折算、史低计算）
        │
        ▼
steamlive.sqlite（预聚合读模型）          hub.sqlite（可选：锁区名单与基础元数据）
        │                                       │（只读打开，缺文件时锁区名单自动降级）
        └───────────────────┬───────────────────┘
                            ▼
                server.mjs（查询 + 60s 缓存 + 鉴权/限流）
                            │
                            ▼
                public/ 静态页面 + /api/* JSON
```

### 读模型主要表

| 表 | 主键 | 说明 |
|---|---|---|
| `game` | `appid` | 名称（中/英）、封面、类型、评分、评测数、在线/峰值、本站史低 |
| `price` | `(appid, region)` | 本币折后价、原价、`price_cny`、折扣、截止时间、抓取时间 |
| `low` | `(appid, region)` | 本站观测史低（本币 + 折 ¥ + 观测时间） |
| `region` | `cc` | 地区展示名 / 币种 / 标识 / 排序 |
| `fx` | `ccy` | `cny_per_unit`（抓取阶段折算汇率快照） |
| `free_game` | `appid` | 免费游戏（竖版封面、口碑、喜加一标记、新上架名次） |
| `upcoming` | `appid` | 即将上线（竖版封面、发售日、类型、价格三态、愿望单） |
| `post` | `id` | 折扣汇总帖（`slug` 唯一、`publish_at` 定时发布、`games_snapshot` 快照） |
| `meta` / `run` | — | 抓取元信息与运行记录 |

口径纪律：
- `price_cny`、评分、在线人数允许为 `null`，排序与展示均容忍 `null`，绝不把缺失写成 `0`。
- 「史低在售」优先对照主库 ITAD 国区史低（容差 `max(¥0.5, 1%)`），无记录时回退本站观测史低。
- 数据未就绪或读库不可用时返回 `503 + not_ready / db_unavailable`，不返回编造数据。
- 资讯卡片保存发布时快照；定时生效靠查询 `publish_at <= now`，无需额外发布守护进程。
- 查询全部使用参数占位符绑定与排序字段白名单，不拼接用户输入进 SQL。

## 内容维护脚本

三个脚本均位于 `scripts/`，统一使用跨平台 `path.resolve`，默认从 `STEAMLIVE_DB` / `.env` 或 `<项目目录>/data/` 读取数据库路径，也支持 `--db=<路径>` 覆盖：

```bash
# 1) 单篇汇总帖生成（5 个主题：under10 / top_rated / deepest / indie / hot）
node scripts/make-digest.mjs --list-themes
node scripts/make-digest.mjs --theme=under10 --limit=24 --publish=now
node scripts/make-digest.mjs --theme=deepest --publish="random:180,720"
node scripts/make-digest.mjs --theme=top_rated --dryRun

# 2) 每周批处理（默认 3 篇，同一 ISO 周幂等；--force 强制重跑，--dryRun 只预览）
node scripts/weekly-digest.mjs --dryRun
node scripts/weekly-digest.mjs --force

# 3) 导出全量游戏详情为 gzip NDJSON（字段与 /api/game/<appid> 一致）
node scripts/export-games-jsonl.mjs --out=./dist/games.jsonl.gz
```

## 缓存、性能与主题

- 默认 60 秒内存缓存，采用 **stale-while-revalidate + 单飞后台刷新**（过期先返回旧值、后台异步重算替换）；容量超 400 键按最旧条目淘汰；重聚合结果按 `meta.last_run` 与主库文件指纹记忆化约 30 分钟；启动时可串行预热首屏接口。
- 静态模板按 mtime 缓存；CSS/JS 缓存 300s，图片等静态资源缓存 3600s；响应体超过 1KB 且客户端支持时自动 gzip 压缩。
- 3 套主题（Steam 经典 / 赛博朋克 / 极光夜航）× 深/浅明暗模式独立组合，选择存于 `localStorage`（`sl.theme` / `sl.skin`），首帧内联脚本套用不闪屏；国旗全部为内联 SVG。

## 测试

```bash
npm test
# 或
node --test test/api.test.mjs
```

共 **33 项测试**：使用临时目录中的夹具 SQLite 库与独立端口子进程，不访问任何真实数据库。除业务口径、资讯、缓存、模板转义外，专门覆盖：
- 跨平台默认路径解析与 `.env` 解析优先级
- HMAC 票据签名篡改、过期、跨 IP/UA 重放拒绝，常量时间比较与 XFF 信任边界
- `API Token` 模式下 401/200 与页面不泄露 Token、探针不回显文件路径
- 票据模式下裸 `curl` 领票拒绝、跨站来源拒绝、合法票据放行与 HTML 标记注入
- 按 IP 限流返回 `429 + Retry-After`、伪造 `X-Forwarded-For` 不能绕过限流
- 超大分页与非数值参数收敛不触发 500、编码路径穿越拒绝、静态扩展名白名单

## 目录结构

```
.
├── server.mjs                     # HTTP 服务入口（路由、鉴权限流接入、缓存、模板注入、API）
├── package.json
├── .env.example                   # 环境变量模板（不含真实密钥）
├── lib/
│   ├── config.mjs                 # 跨平台配置与 .env 解析（默认 <项目>/data/*.sqlite）
│   ├── security.mjs               # HMAC 票据、常量时间比较、限流器、客户端 IP 与同源校验
│   ├── store.mjs                  # SQLite 只读查询层与聚合口径
│   ├── news.mjs                   # 资讯存储与去重幂等
│   └── digest.mjs                 # 汇总帖选品与文案引擎
├── public/                        # 静态页面与前端资源（app.js 内含统一 apiFetch 票据封装）
├── scripts/
│   ├── start.sh                   # Linux/macOS 启动脚本（POSIX sh）
│   ├── start.cmd                  # Windows CMD 启动脚本
│   ├── start.ps1                  # PowerShell 跨平台启动脚本
│   ├── make-digest.mjs            # 单篇汇总帖 CLI
│   ├── weekly-digest.mjs          # 周更批处理
│   └── export-games-jsonl.mjs     # 游戏详情 NDJSON.gz 导出
├── deploy/
│   ├── systemd/steamlive.service  # Linux systemd 服务模板
│   └── windows/register-task.ps1  # Windows 计划任务注册脚本（通用参数）
└── test/
    └── api.test.mjs               # 33 项回归与安全测试（临时夹具库）
```

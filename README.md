# SteamLive

公开的 Steam 促销信息聚合站：**特惠排行 · 热卖打折 · 地区低价 · 锁区游戏 · 全区比价 · 汇率换算 · 折扣汇总资讯**。

- 线上示例：[https://hub.leansoftx.com/steamlive/](https://steamvault.cn/)
- 运行形态：零 npm 依赖的 Node.js HTTP 服务（静态页面 + JSON API），以**只读**方式访问本地 SQLite 读模型，请求期不写库、不跨库 join、不做汇率换算。
- 开源协议说明：本仓库为 SteamLive 网站源码归档；Valve、Steam 及其游戏素材版权归各自权利人所有。本站为非官方公开价格信息聚合，不提供代购、登录代理或代付。

## 页面

默认路径前缀为 `/steamlive`（可通过 `--base` 或 `STEAMLIVE_BASE` 修改）。

| 路径 | 内容 |
|---|---|
| `/steamlive/` | 特卖活动轮播、今日最大折扣、折扣分布仪表、KPI 仪表条、季节特卖倒计时横幅、排行榜三列（人气 / 折扣 / 史低）、本周精选、热卖打折、免费游戏、即将上线、特惠资讯、地区低价、即将结束 |
| `/steamlive/deals` | 折扣中心：折扣力度 / 类型 / 价格 / 好评率 / 排序 / 搜索 / 分页（筛选条件写入 URL，可直接分享） |
| `/steamlive/rank` | 排行榜：在线人数、折扣力度、好评率、史低在售 |
| `/steamlive/region` | 地区总览（内联 SVG 国旗）+ 比基准区便宜的条目 + 口径说明 |
| `/steamlive/fx` | 汇率换算 · 报价评估：即期 + Steam 参考结算双锚点换算、充值报价公平性评估、全币种看板 |
| `/steamlive/locked` | 锁区游戏：外区有价 + 完整锁区名单（分类 / 类型 / 排序 / 搜索 / 分页） |
| `/steamlive/news` | 资讯：折扣汇总帖列表（导语 + 游戏卡片，支持定时发布） |
| `/steamlive/news/<slug>` | 单篇汇总帖（独立链接可分享；未到发布时间或不存在返回 404） |
| `/steamlive/game/<appid>` | 单游戏详情：全区比价表（标最低区）、本区价、本站观测史低；锁区游戏标「国区未售」（详情页标题由服务端注入，便于分享与收录） |

## 技术栈与要求

- **Node.js >= 22.5**（使用内置 `node:http`、`node:sqlite` 的 `DatabaseSync`、`zlib`，无需 `npm install`）。
- 数据库：SQLite（`steamlive.sqlite` 读模型 + 可选的 `hub.sqlite` 元数据/锁区主库）。
- 抓取与读模型生产由外部采集管道（data-hub 的 `steamlive-deals` / `steamlive-free` / `steamlive-upcoming` 等源）负责；本服务只消费已生成的读模型库。

## 架构与数据流

```
Steam 商店公开接口 / 公开汇率接口
        │
        ▼
外部采集管道（定时抓取、跨区比价、人民币折算、史低计算）
        │
        ▼
steamlive.sqlite（预聚合读模型）          hub.sqlite（可选：region_blocked 锁区名单、app 元数据）
        │                                       │（只读打开，缺文件时锁区功能自动降级）
        └───────────────────┬───────────────────┘
                            ▼
                server.mjs（只读查询 + 60s 内存缓存）
                            │
                            ▼
                public/ 静态页面 + /api/* JSON
```

### 读模型主要表结构

| 表 | 主键 | 说明 |
|---|---|---|
| `game` | `appid` | 名称（中/英）、封面、类型、评分、评测数、在线/峰值、本站史低 |
| `price` | `(appid, region)` | 本币折后价、原价、折合人民币价（`price_cny`）、折扣、截止时间、抓取时间 |
| `low` | `(appid, region)` | 本站观测史低（本币 + 折 ¥ + 观测时间） |
| `region` | `cc` | 地区展示名 / 币种 / 标识 / 排序 |
| `fx` | `ccy` | 抓取阶段折算用的汇率快照（`cny_per_unit`，1 单位外币折合多少人民币） |
| `free_game` | `appid` | 免费游戏（竖版封面、口碑、喜加一标记、新上架名次） |
| `upcoming` | `appid` | 即将上线（竖版封面、发售日、类型、价格三态、愿望单数） |
| `post` | `id` | 折扣汇总帖（`slug` 唯一、`publish_at` 定时发布、`games_snapshot` 发布时快照） |
| `meta` / `run` | — | 抓取元信息（如 `last_run`、`digest_week`）/ 最近运行记录 |

口径纪律：
- `price_cny`、评分、在线人数允许为 `null`（汇率缺失或该区不可见），排序与展示均容忍 `null`，绝不把缺失写成 `0`。
- 「史低在售」优先对照主库 `historical_low` 的 ITAD 国区史低（容差 `max(¥0.5, 1%)`），无记录时回退本站观测史低。
- 读库不可用或数据未就绪时如实返回 **503 + `not_ready`**，不返回编造的假数据。
- 资讯帖卡片存发布时快照，发布后内容不受后续价格波动影响；定时生效靠查询条件 `publish_at <= now`，无需额外发布进程。

## 快速开始

```bash
# 直接启动（默认监听 127.0.0.1:19001，前缀 /steamlive）
node server.mjs

# 显式指定端口、前缀与数据库路径
node server.mjs --port=19001 --host=127.0.0.1 --base=/steamlive \
  --db=/path/to/steamlive.sqlite --hub=/path/to/hub.sqlite
```

也可以直接使用 npm script（默认参数等价于 `--port=19001 --base=/steamlive`）：

```bash
npm start
```

启动后访问 `http://127.0.0.1:19001/steamlive/`，健康探针为 `http://127.0.0.1:19001/steamlive/health`。

### 配置项（CLI 参数与环境变量）

CLI 参数优先级高于环境变量，两者都高于内置默认值。

| CLI 参数 | 环境变量 | 默认值 | 说明 |
|---|---|---|---|
| `--port` | `STEAMLIVE_PORT` | `19001` | HTTP 监听端口 |
| `--host` | `STEAMLIVE_HOST` | `127.0.0.1` | HTTP 监听地址 |
| `--base` | `STEAMLIVE_BASE` | `/steamlive` | URL 路径前缀（反代挂载子路径时保持一致） |
| `--db` | `STEAMLIVE_DB` | `C:/sqlite-data/steamlive.sqlite` | SteamLive 读模型库路径 |
| `--hub` | `STEAMLIVE_HUB_DB` | `C:/sqlite-data/hub.sqlite` | 主库路径（只读；缺失时锁区名单自动降级） |
| `--log` | `STEAMLIVE_LOG` | 无（仅 stdout） | 追加日志文件路径 |
| `--cacheTtl` | `STEAMLIVE_CACHE_TTL` | `60`（秒） | 内存缓存 TTL |

## HTTP API

所有接口均挂载在 `--base` 前缀下（下文以默认 `/steamlive` 为例）。

| 接口 | 说明 |
|---|---|
| `GET /steamlive/health` | 健康探针：`ready`、`lastRun`、行数、帖子计数、缓存统计（不缓存） |
| `GET /steamlive/api/meta` | 上次抓取时间、统计、区域表、各区概览 |
| `GET /steamlive/api/home?region=cn` | 首页聚合数据（活动窗口 / KPI / 轮播 / 最大折扣 / 精选 / 热卖 / 免费 / 即将上线 / 资讯 / 地区低价等） |
| `GET /steamlive/api/deals?region=&minDiscount=&genre=&maxPrice=&minRating=&sort=&q=&page=&size=` | 折扣列表（`total` + `items`） |
| `GET /steamlive/api/rank`（`type=players/discount/rating/low`） | 榜单数据 |
| `GET /steamlive/api/regions` | 各区在售数量 / 均价（折合人民币） |
| `GET /steamlive/api/region-lows?base=cn&limit=24` | 跨区价差（最低价区与差额） |
| `GET /steamlive/api/fx` | 抓取阶段写入的折算汇率快照（`1 单位外币 = 多少 CNY`） |
| `GET /steamlive/api/locked?priced=1&category=&genre=&sort=&q=&page=&size=` | 锁区游戏（`priced=1` 只看外区有价） |
| `GET /steamlive/api/game/<appid>` | 单游戏全区价格、本站史低、最低价区与锁区标记 |
| `GET /steamlive/api/news?region=&page=&size=` | 已发布资讯列表（不含未到 `publish_at` 的定时帖） |
| `GET /steamlive/api/news/<slug>` | 单篇资讯详情（未发布/不存在返回 404） |
| `GET /steamlive/api/search?q=<关键词>&region=cn` | 按中英文名称搜索（最多 20 条） |

## 内容脚本（`scripts/`）

以下脚本直接操作 SQLite 读模型库，均可通过 `--db=<path>` 或环境变量 `STEAMLIVE_DB` 指定数据库。

### 1. 生成单篇折扣汇总帖 `make-digest.mjs`

```bash
node scripts/make-digest.mjs --list-themes
node scripts/make-digest.mjs --theme=under10 --limit=24 --publish=now --db=./data/steamlive.sqlite
node scripts/make-digest.mjs --theme=deepest --publish="random:180,720" --db=./data/steamlive.sqlite
node scripts/make-digest.mjs --theme=top_rated --dryRun --db=./data/steamlive.sqlite
```

- 内置主题：`under10`（低价特惠）、`top_rated`（高好评）、`deepest`（深折）、`indie`（独立游戏）、`hot`（热门）。
- `--publish` 支持 `now`（默认）、`random`、`random:<最小分钟>,<最大分钟>`、ISO 时间字符串、`+<小时>`。
- 支持 `--title` / `--subtitle` / `--intro` / `--slug` 覆盖文案、`--seed` 固定随机种子、`--dryRun` 只预览不写库。
- 选品 SQL 全部可复核，生成时会抽检实际条数、价格区间与最低折扣写入副标题/导语。

### 2. 每周批处理 `weekly-digest.mjs`

```bash
# 生成前先预览（不写库）
node scripts/weekly-digest.mjs --dryRun --db=./data/steamlive.sqlite
# 正式执行（同一 ISO 周幂等，默认生成 3 篇，随机分布在未来 0.5h~6 天发布）
node scripts/weekly-digest.mjs --db=./data/steamlive.sqlite
# 忽略本周幂等强制重跑
node scripts/weekly-digest.mjs --force --db=./data/steamlive.sqlite
```

建议配合 cron / Windows 计划任务在每周抓取完成后运行；脚本按 ISO 周（含跨年周修正）记录 `meta.digest_week` 实现幂等。

### 3. 导出游戏详情 NDJSON `export-games-jsonl.mjs`

把站点「单游戏详情」接口的完整 JSON 结构逐行导出为 gzip 压缩的 NDJSON（可用于同步到其他存储或静态镜像的动态数据层）：

```bash
node scripts/export-games-jsonl.mjs --out=./dist/games.jsonl.gz --db=./data/steamlive.sqlite --hub=./data/hub.sqlite
```

导出 appid 集合取 `game` ∪ `price` ∪ `region_blocked`（若提供 `--hub`），单行格式与 `GET /api/game/<appid>` 返回值一致。

## 性能与缓存设计

- **60s 内存缓存**：默认 60 秒 TTL（`--cacheTtl` 可调），单条响应 gzip 压缩；HTTP 200 响应带 `Cache-Control: public, max-age=60, stale-while-revalidate=300`，非 200 响应一律 `no-store`。
- **stale-while-revalidate + 单飞刷新**：缓存过期时先立即返回旧值，由后台 `setImmediate` 单飞重算后替换，避免并发请求同时打到 SQLite；未命中时同步计算并放入缓存，缓存容量超 400 键时按最旧条目淘汰。
- **重聚合记忆化**：跨区重聚合结果额外按 `meta.last_run` 与主库文件指纹记忆化（约 30 分钟窗口），避免重复全表扫描；进程启动时做缓存预热。
- **模板与静态缓存**：HTML 模板按 mtime 失效缓存；详情页服务端注入转义后的标题与 meta，前端带骨架屏与导航预取（`/api/search`、`/api/home` 等）。
- **图标自绘**：地区国旗全部使用内联 SVG（避免部分 Windows 环境不渲染 emoji 国旗），主题缩略图为本地 SVG。

## 外观与主题

提供 **3 套站点主题 × 深/浅明暗模式**，可独立组合，选择保存在 `localStorage`（`sl.theme` / `sl.skin`），首帧内联脚本提前套用避免闪烁：

| 主题 | 样式文件 | 特点 |
|---|---|---|
| Steam 经典（默认） | `public/assets/app.css` | 经典 Steam 深蓝 / 白色明暗双模式 |
| 赛博朋克 | `public/assets/theme.css` | 墨黑/纸白基底 + 霓虹青/品红、CRT 扫描线、故障色散与切角组件（默认 `media` 停用，按需启用） |
| 极光夜航 | `public/assets/skins.css` | 青绿极光配色 + 圆角玻璃质感卡片 |

顶栏调色板按钮打开主题浮层，主题选择器样式位于 `public/assets/theme-picker.css`，版本号查询参数控制静态资源缓存刷新。

`/steamlive/fx` 页面使用的汇率引擎 `public/assets/fx-core.lib.js`（即期 + Steam 结算双锚点、带 payload 新鲜度校验与多源降级）与报价评估纯函数库 `public/assets/topup-quote.lib.js` 位于 `public/assets/` 下，可直接在浏览器或 Node 中复用。

## 测试

测试零外部依赖，使用临时目录中动态创建的**夹具 SQLite 数据库**并启动随机端口子进程，不读取也不修改真实数据库：

```bash
npm test
# 或
node --test test/api.test.mjs
```

覆盖读模型查询口径（折扣/区域过滤、`null` 价格排序）、资讯发布与定时可见性、汇总帖生成幂等与文案、HTTP 路由与前缀保留、健康探针、503 降级行为、模板 HTML 转义、主题资源版本与缓存刷新逻辑等 27 个用例。

## 部署建议

1. 用反向代理（如 IIS ARR / Nginx）把公网子路径 `^/steamlive(/.*)?$` **保留前缀**转发到 `http://127.0.0.1:19001`。
2. 用进程守护（systemd、Windows 计划任务/NSSM/pm2 等）托管 `node server.mjs ...`，确保异常退出自动拉起。
3. 读模型库由采集管道定期更新，本服务只读访问；发布资讯或周更脚本写入 `post` 表时会使用 `busy_timeout` 等待锁。
4. 采集侧建议固定频次（如每天两次 Steam 换档后）执行，避免高频请求商店公开接口。

## 已知边界

- 折扣发现主要依赖国区搜索结果，仅在他区单独打折的少量条目可能未覆盖；不支持按「是否能跨区域购买/激活」做购买建议（锁区页仅展示价格与名单状态）。
- 不含 DLC / 捆绑包展示；本站观测史低随观测轮次积累逐步收敛，早期记录可能偏高。
- 汇率快照取自抓取时刻，页面实时汇率换算工具与商店最终结算价可能存在差异，请以 Steam 商店页面为准。

## 目录结构

```
.
├── server.mjs              # 零依赖 HTTP 服务入口（路由、缓存、模板注入、API）
├── package.json
├── lib/
│   ├── store.mjs           # SQLite 只读查询层与聚合口径
│   ├── news.mjs            # 资讯 post 表存储、幂等与去重
│   └── digest.mjs          # 折扣汇总帖选品与文案生成引擎
├── public/                 # 静态页面与前端资源
│   ├── *.html              # 首页、折扣、排行、地区、汇率、锁区、资讯、详情页模板
│   └── assets/             # CSS / JS / 内联 SVG 皮肤 / 汇率与报价引擎 / 特卖主视觉
├── scripts/
│   ├── make-digest.mjs     # 单篇汇总帖 CLI
│   ├── weekly-digest.mjs   # 每周批处理（ISO 周幂等）
│   └── export-games-jsonl.mjs # 导出游戏详情 NDJSON.gz
└── test/
    └── api.test.mjs        # 回归测试（临时夹具库）
```

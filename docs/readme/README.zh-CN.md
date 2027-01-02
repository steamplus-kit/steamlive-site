<h1 align="center">SteamLive</h1>

<p align="center">
  <a href="../../README.md">English</a> |
  <strong>简体中文</strong>
</p>

<p align="center">
  可自行部署的 Steam 特惠、地区价格与锁区游戏网站，采用 Bun 工作区 monorepo 与 SQLite，无第三方 npm 依赖。在线站点：<a href="https://steamvault.cn/">steamvault.cn</a>。
</p>

SteamLive 只展示数据，不负责采集。数据库需由另外的采集器写入，本仓库不含采集器；所需的表见[读模型](../architecture/read-model.md)（英文）。

## 功能

- 按折扣力度滑块（折数与省百分比联动）、快捷折扣档、史低在售、类型、价格和好评率筛选当前特惠，筛选结果的网址可直接分享。
- 折扣中心与锁区游戏库支持按 Steam 社区标签筛选：多标签「同时包含 / 任一匹配」、排除标签、玩法精选标签组与中英文标签搜索。
- 按在线人数、折扣、好评率或史低查看排行。
- 随机折扣推荐：只从当前区打折的非免费游戏中按口碑与热度加权抽取，也可勾选喜好类型按类型推荐；喜好自动保存在本机浏览器，同轮不重复并支持换一批。
- 对比同一款游戏在所有已采集地区的价格。
- 列出国区未售的游戏及其外区价格。
- 换算汇率，判断钱包充值报价是否合理。
- 根据数据库生成折扣汇总帖，并定时发布。
- 引导访客通过 Telegram、RSS 或 Discord 订阅降价提醒。

网站界面为简体中文。

## 本地运行

需要 Bun 1.2 或更高版本，无需下载第三方依赖，也无需构建。

1. 获取代码、链接本地工作区并创建配置文件：

   ```sh
   git clone https://github.com/steamplus-kit/steamlive-site.git
   cd steamlive-site
   bun install
   cp .env.example .env
   ```

2. 将采集器生成的数据库放到 `data/steamlive.sqlite`，或在 `.env` 中设置 `STEAMLIVE_DB`。
3. 在仓库根目录启动服务：

   ```sh
   bun run start
   ```

4. 打开 <http://127.0.0.1:19001/steamlive/>。

缺少数据库时，网站会返回 503。可访问 `/steamlive/health` 检查：数据库可用后，`ready` 为 `true`。

## 配置

配置的优先级依次为命令行参数、环境变量、`.env`、默认值。常用配置的说明见 [`.env.example`](../../.env.example)。

| 配置项 | 用途 |
| --- | --- |
| `STEAMLIVE_HOST`、`STEAMLIVE_PORT` | 修改监听地址和端口 |
| `STEAMLIVE_BASE` | 修改网址前缀 `/steamlive`；部署在域名根路径时设为 `/` |
| `STEAMLIVE_DB` | 指定主数据库 |
| `STEAMLIVE_HUB_DB` | 指定可选的锁区游戏数据库 |
| `STEAMLIVE_TAGS_DB` | 指定社区标签缓存库（默认在主库同目录下生成独立的 `steamlive-tags.sqlite` WAL 边车库，不改动采集器主库表结构） |
| `STEAMLIVE_NO_TAG_SYNC` | 设为 `1` 关闭后台从 Steam 公开标签接口抓取标签（已缓存的标签照常使用） |
| `STEAMLIVE_API_SECRET` | 保护公开网站的 API |
| `STEAMLIVE_API_TOKEN` | 保护供服务端调用的 API |
| `STEAMLIVE_RATE_LIMIT_RPM` | 限制每个客户端 IP 的 API 请求频率 |

本机其他用户能看到命令行参数，因此密钥只应写在 `.env` 或环境变量中。API 保护和限流默认关闭，将网站开放到公网前请先阅读[部署指南](../deployment.md)（英文）。

## 内容脚本

在仓库根目录运行。加上 `--dryRun` 只预览帖子，不会发布。

```sh
bun apps/web/scripts/make-digest.mjs --list-themes
bun apps/web/scripts/make-digest.mjs --theme=under10 --dryRun
bun apps/web/scripts/weekly-digest.mjs --dryRun
bun apps/web/scripts/export-games-jsonl.mjs --out=./dist/games.jsonl.gz
bun apps/web/scripts/sync-tags.mjs --scope=deals
```

前三条命令分别用于列出主题、生成单篇汇总帖和生成每周汇总帖，第四条将全部游戏导出为压缩的 NDJSON。`sync-tags.mjs` 用于手动预热或刷新 Steam 社区标签缓存（`--scope=all` 同时覆盖非折扣游戏）；服务端默认也会在启动后与定时周期后台增量同步。

### 筛选接口参数

`/api/deals` 支持 `minDiscount` 与 `maxDiscount`（折扣率上下限，0–100）、`lowOnly=1`（现价达到观测史低）、`tags`（逗号分隔的 Steam 标签 ID）、`tagMode`（`all` 默认全部包含，或 `any` 任一匹配）、`excludeTags`（逗号分隔的排除标签 ID）、`tagGroups`（逗号分隔的玩法精选组 key，取自 `/api/tags` 返回的 `groups`）。`/api/locked` 同样支持 `tags`、`tagMode`、`excludeTags`、`tagGroups`。`GET /api/tags` 返回标签词典（含中英文名称与出现次数）、玩法精选组和缓存同步状态。

`GET /api/random` 只从 `region` 指定区域的打折付费游戏中抽取：`mode=all`（默认，按口碑与热度加权）或 `mode=type`（传逗号分隔的 Steam 标签 ID `tags`，`tagMode` 默认为 `any` 命中任一类型，`all` 表示同时具备全部所选类型）。另支持 `minDiscount`（0–95）、`seed`、`offset`、`size`（1–24，默认 24）。每次响应都带 `types`（预设类型及当前区各类型的折扣游戏数），前端无需额外请求标签词典。`mode=fav` 已从收藏抽功能下架，统一回退到 `all`。

## 开发

在仓库根目录运行测试。测试使用临时数据库，不会接触真实数据。

```sh
bun test
```

修改代码前请阅读 [ARCHITECTURE.md](../../ARCHITECTURE.md)，协作规则见 [AGENTS.md](../../AGENTS.md)。问题和建议请提交到 [GitHub Issues](https://github.com/steamplus-kit/steamlive-site/issues)。

## 许可证

本仓库不包含许可证文件，因此没有授予任何再使用许可。

SteamLive 与 Valve 没有关联。Steam 及游戏的名称和素材归 Valve 及各自权利人所有。

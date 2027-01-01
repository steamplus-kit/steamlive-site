<h1 align="center">SteamLive</h1>

<p align="center">
  <a href="../../README.md">English</a> |
  <strong>简体中文</strong>
</p>

<p align="center">
  可自行部署的 Steam 特惠、地区价格与锁区游戏网站，基于 Node.js 和 SQLite，没有 npm 依赖。在线站点：<a href="https://steamvault.cn/">steamvault.cn</a>。
</p>

SteamLive 只展示数据，不负责采集。数据库需由另外的采集器写入，本仓库不含采集器；所需的表见[读模型](../architecture/read-model.md)（英文）。

## 功能

- 按折扣、类型、价格和好评率筛选当前特惠，筛选结果的网址可直接分享。
- 按在线人数、折扣、好评率或史低查看排行。
- 对比同一款游戏在所有已采集地区的价格。
- 列出国区未售的游戏及其外区价格。
- 换算汇率，判断钱包充值报价是否合理。
- 根据数据库生成折扣汇总帖，并定时发布。
- 引导访客通过 Telegram、RSS 或 Discord 订阅降价提醒。

网站界面为简体中文。

## 本地运行

需要 Node.js 22.5 或更高版本，无需安装依赖，也无需构建。

1. 获取代码并创建配置文件：

   ```sh
   git clone https://github.com/steamplus-kit/steamlive-site.git
   cd steamlive-site
   cp .env.example .env
   ```

2. 将采集器生成的数据库放到 `data/steamlive.sqlite`，或在 `.env` 中设置 `STEAMLIVE_DB`。
3. 在仓库根目录启动服务：

   ```sh
   node server.mjs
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
| `STEAMLIVE_API_SECRET` | 保护公开网站的 API |
| `STEAMLIVE_API_TOKEN` | 保护供服务端调用的 API |
| `STEAMLIVE_RATE_LIMIT_RPM` | 限制每个客户端 IP 的 API 请求频率 |

本机其他用户能看到命令行参数，因此密钥只应写在 `.env` 或环境变量中。API 保护和限流默认关闭，将网站开放到公网前请先阅读[部署指南](../deployment.md)（英文）。

## 内容脚本

在仓库根目录运行。加上 `--dryRun` 只预览帖子，不会发布。

```sh
node scripts/make-digest.mjs --list-themes
node scripts/make-digest.mjs --theme=under10 --dryRun
node scripts/weekly-digest.mjs --dryRun
node scripts/export-games-jsonl.mjs --out=./dist/games.jsonl.gz
```

前三条命令分别用于列出主题、生成单篇汇总帖和生成每周汇总帖，最后一条将全部游戏导出为压缩的 NDJSON。

## 开发

在仓库根目录运行测试。测试使用临时数据库，不会接触真实数据。

```sh
npm test
```

修改代码前请阅读 [ARCHITECTURE.md](../../ARCHITECTURE.md)，协作规则见 [AGENTS.md](../../AGENTS.md)。问题和建议请提交到 [GitHub Issues](https://github.com/steamplus-kit/steamlive-site/issues)。

## 许可证

本仓库不包含许可证文件，因此没有授予任何再使用许可。

SteamLive 与 Valve 没有关联。Steam 及游戏的名称和素材归 Valve 及各自权利人所有。

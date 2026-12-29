# Proxy Rules Management

轻量自托管的分流规则管理面板，集中维护规则并生成 Clash Verge Rev、Shadowrocket 和 FlClash 接入配置。**不管理机场与节点。**

| 页面 | 功能 |
| --- | --- |
| 规则 | 粘贴网址添加域名、批量导入、调整分类优先级，用命中测试查看首条匹配和被覆盖的规则 |
| 来源 | 从常用预设或自定义 URL、GeoSite、GeoIP 添加规则源，手动同步或按间隔自动更新 |
| 订阅 | 管理分类的私密、公开或关闭状态，一键套用白名单或黑名单预设，为各客户端生成接入配置 |
| 设置 | 配置站点地址、GitHub 镜像和上游代理，管理 API Key，接入[浏览器扩展](extension/)、书签与 iOS 快捷指令，在线改密和备份恢复 |

## 界面预览

![规则管理（暗色）](docs/screenshots/rules-dark.png)

![客户端接入工作台（亮色）](docs/screenshots/subscriptions-light.png)

<details>
<summary>更多截图（远程来源 / 手机端一键导入小火箭）</summary>

<br>

**远程来源管理**

![远程来源管理](docs/screenshots/sources-dark.png)

**手机端 · Shadowrocket 一键导入**

<img src="docs/screenshots/mobile-shadowrocket-dark.png" alt="手机端 Shadowrocket 一键导入" width="320" />

</details>

## 快速部署

### 本机体验

安装 Docker 和 Docker Compose，在终端执行：

```sh
git clone https://github.com/XVVLN/proxy-rules-management.git
cd proxy-rules-management
cp .env.example .env
chmod 600 .env
```

编辑 `.env`，设置管理密码 `ADMIN_PASSWORD`。运行两次 `openssl rand -hex 32`，将两个不同的随机值填入 `SESSION_SECRET` 和 `RULE_TOKEN`。本机体验时留空 `BASE_URL`。

```sh
docker compose up -d --build
```

打开 [管理后台](http://127.0.0.1:5173/admin)。默认仅本机可访问，手机接入请使用可访问的 HTTPS 地址。

### VPS 与 HTTPS 反代

沿用上述步骤，在启动前将 `BASE_URL` 设为实际公网地址，例如 `https://rules.example.com`。保留 `BIND_HOST=127.0.0.1`，让同机反向代理将 HTTPS 请求转到 `127.0.0.1:5173`，传递 `Host`、`X-Forwarded-For` 和 `X-Forwarded-Proto`。不要对公网开放应用端口。

SQLite 数据保存在挂载到 `/app/data` 的 Docker 命名卷中。更新前先备份，在项目目录运行 `git pull --ff-only` 和 `docker compose up -d --build`。避免使用会删除数据卷的 `docker compose down -v`。

### Cloudflare Workers

1. 将仓库导入 Workers Builds，构建命令填 `pnpm build`，部署命令填 `pnpm deploy`。
2. 按 [wrangler.toml](wrangler.toml) 部署，确认 D1 数据库绑定名为 `DB`。首次请求会自动迁移数据库。
3. 在 Worker 的运行时设置中将 `ADMIN_PASSWORD`、`SESSION_SECRET`、`RULE_TOKEN` 设为[密钥](https://developers.cloudflare.com/workers/configuration/secrets/)，将 `BASE_URL` 设为实际 HTTPS 地址。保存并部署后访问 `/admin`。

## 接入客户端

首次使用可在「规则」点击「一键初始化推荐方案」，也可手动创建分类并在「来源」添加规则源。分类从上到下匹配，命中即停。

在「订阅」中选择客户端和预设。**白名单**适合国内直连、其余走代理，**黑名单**适合指定网站走代理、其余直连。预设只调整出口策略，不会自动添加规则源。核对分类出口和兜底出口后保存。

- **Clash Verge Rev**：复制远程扩展脚本链接，新建 Script 并绑定现有订阅，切到「规则」模式。`AUTO` 自动识别主策略组，没有可用组时使用首个可用节点，两者都没有时保留原配置。
- **Shadowrocket**：在 iPhone Safari 中点击「一键导入」，或将完整配置订阅链接添加到「配置」。选中下载的配置并启用，将「全局路由」切到「配置」。
- **FlClash**：将 JS 覆写脚本绑定到已有配置，切到「规则」模式。也可合并 YAML 片段中的 `rule-providers` 和 `rules`，将其中的 `PROXY` 换成已有策略组名。

电脑用户可直接在 Chrome 或 Edge 加载仓库自带的 [`extension/`](extension/) 文件夹，无需构建。打开「设置 → API Key → 快捷接入」复制面板地址，或查看[扩展安装与免安装书签步骤](docs/client-setup.md#电脑端快捷添加)。

[客户端接入、验证生效与常见问题](docs/client-setup.md)

## 安全与备份

- 私密订阅链接中含有 `RULE_TOKEN`，请勿公开分享链接、脚本或完整配置。
- 上游代理仅适用于 Node / Docker，请确保代理可信。JSON 备份不包含代理配置，迁移到新实例后需重新填写。

## 许可

本项目采用 [MIT 许可证](LICENSE)。

# Meme Control Console

`meme.dmechai.com` 是 DMech AI 的 Meme 工具后台。当前包含第一个脚本：一个 Chrome/Edge Manifest V3 浏览器插件，在用户明确开启监听后识别复制的 CA，并在 GMGN 的对应代币页中复用已有页面或打开新窗口。

后台首页提供“下载浏览器插件”按钮，会动态生成不含数据库和运行数据的 `meme-clipboard-extension.zip`。插件弹窗内可调整默认链、是否复用已有 GMGN 页面、桌面通知和监听状态。

## 运行

```bash
docker compose up -d --build
curl -fsS http://127.0.0.1:8788/healthz
```

生产容器仅监听 `127.0.0.1:8788`，数据保存在 Compose 卷 `meme-data`。后台页面由统一 Nginx 通过 OPC/Cloudflare Access 保护；插件的 `/api/extension/*` 端点使用一次性采集码和会话令牌，不绕过后台数据安全。

部署 Cloudflare Access 时，需要给 `meme.dmechai.com/api/extension/*` 增加一个只允许该路径的 Bypass/公开策略，让插件在没有 Access 页面 Cookie 时到达 Nginx；安全性由高熵一次性采集码、随机会话令牌和可撤销连接承担。若组织策略不允许公开路径，应改用 Cloudflare Access Service Token，并在插件请求中注入对应的受保护凭据，不能只依赖 Nginx。

## 设计边界

- 只生成研究跳转，不执行交易、签名、跟单或自动发布。
- 原始剪贴板文本只在插件本地解析；后台只保存连接状态、心跳和成功定位事件。
- EVM CA 无法证明 BSC、Base 或 Robinhood 归属；插件支持文本链名提示和可配置默认链。
- 采集码只可绑定一次，后台只存哈希；撤销后会话立即失效。

研究依据与公开来源见 [`docs/research.md`](docs/research.md)，插件安装说明见 [`extension/README.md`](extension/README.md)。

## 插件验证与发布

剪贴板修复必须运行 [`tests/README.md`](tests/README.md) 中的真实浏览器测试，不能只根据语法检查或模拟消息判断可用。系统剪贴板、网页复制按钮、弹窗关闭、暂停恢复和重载均在测试范围内。

修改网页或插件后执行 `docker compose up -d --build` 才会更新线上容器。发布后下载线上 ZIP，核对 manifest 版本及扩展文件与本地一致；更新插件需覆盖原加载目录并在扩展管理页重新加载。v0.1.4 开始保留绑定和设置，弹窗显示最近一次成功读取时间。

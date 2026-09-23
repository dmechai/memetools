# Meme Control Console

`meme.dmechai.com` 是 DMech AI 的 Meme 工具后台。当前包含第一个脚本：一个 Chrome/Edge Manifest V3 浏览器插件，在用户明确开启监听后识别复制的 CA，并在 GMGN 的对应代币页中复用已有页面或打开新窗口。

## 运行

```bash
docker compose up -d --build
curl -fsS http://127.0.0.1:8788/healthz
```

生产容器仅监听 `127.0.0.1:8788`，数据保存在 Compose 卷 `meme-data`。后台页面由统一 Nginx 通过 OPC/Cloudflare Access 保护；插件的 `/api/extension/*` 端点使用一次性采集码和会话令牌，不绕过后台数据安全。

## 设计边界

- 只生成研究跳转，不执行交易、签名、跟单或自动发布。
- 原始剪贴板文本只在插件本地解析；后台只保存连接状态、心跳和成功定位事件。
- EVM CA 无法证明 BSC、Base 或 Robinhood 归属；插件支持文本链名提示和可配置默认链。
- 采集码只可绑定一次，后台只存哈希；撤销后会话立即失效。

研究依据与公开来源见 [`docs/research.md`](docs/research.md)，插件安装说明见 [`extension/README.md`](extension/README.md)。

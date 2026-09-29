# Meme Toolkit

`meme.dmechai.com` 是 DMech AI 的浏览器工具箱。当前插件提供一个本地剪贴板工具：点击“开启读取”后，插件识别复制的 Solana 或 EVM 合约地址，并按公开流动性自动打开正确链的 GMGN 页面。

插件不需要采集码、登录或后台连接。原始剪贴板只在浏览器本地读取和解析；后台只负责展示工具箱首页和提供插件下载，后续功能继续放进同一个插件。

## 运行

```bash
docker compose up -d --build
curl -fsS http://127.0.0.1:8788/healthz
```

## 安装

在首页下载 ZIP，解压后打开 Chrome/Edge 的 `chrome://extensions`，开启开发者模式，选择“加载已解压的扩展程序”，然后打开插件点击“开启读取”。

## 地址规则

- Solana：32–44 位 Base58 地址，跳转 `/sol/token/<address>`。
- BSC、Base、Robinhood：`0x` 加 40 位十六进制地址。
- EVM 地址没有链信息时，插件查询公开池的流动性和 24 小时交易量，优先打开有流动性的链；查询失败时回退 BSC。
- 已复制 GMGN 代币 URL 时沿用 URL 中的链与地址。

真实浏览器回归测试见 [`tests/README.md`](tests/README.md)。

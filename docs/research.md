# Meme 工具 #01 研究记录

更新时间：2026-09-23。本文记录实现所依据的公开资料与产品判断，避免把“能识别地址”和“知道地址属于哪条 EVM 链”混为一谈。

## 文化与工作流

Web3 meme 交易的高频动作通常发生在信息流、群聊、发射台和跟单工具之间：用户复制合约地址（CA，contract address），快速核对链、流动性、持仓与交易行为，再决定是否继续研究。这个脚本只优化“复制 CA → 打开研究页”的路径，不提供下单、跟单或自动发布。

GMGN 对外定位为多链 meme 交易终端，公开站点与教程强调代币安全信息、链上交易数据和多个发射台来源。GMGN 页面路径在当前实现中采用公开可见的 `/sol/token/<address>`、`/bsc/token/<address>`、`/base/token/<address>` 形式；Robinhood 以 `/robinhood/token/<address>` 作为可配置链 slug，若 GMGN 调整 slug，只需修改插件的 `normalizeChain` / `gmgnUrl`。

## 地址识别

- Solana 公钥通常使用 Base58 编码，常见长度为 32 字节对应 32–44 个字符；实现排除了 Base58 中的 `0`、`O`、`I`、`l`。
- BSC、Base 与 Robinhood 使用 EVM 风格地址，通常是 `0x` 加 40 位十六进制字符。
- 同一个 EVM 地址字符串不编码网络归属；BSC、Base、Robinhood 之间不能仅凭 CA 无误推断。因此插件接受复制文本中的 `BSC` / `Base` / `Robinhood` 上下文，否则使用用户配置的默认链。这个限制在 UI、插件说明和后台说明中明确展示。

## 浏览器权限与隐私

Chrome Extensions 需要 `clipboardRead` 权限。隐藏 Offscreen 页面没有前台焦点，`navigator.clipboard.readText()` 可能被拒绝；v0.1.4 使用扩展权限允许的 DOM 粘贴读取，再以 Clipboard API 作为回退，仅在用户明确开启后运行。网页复制事件无法覆盖 `navigator.clipboard.writeText()` 按钮或桌面应用，因此不能替代系统剪贴板轮询。插件不把原始剪贴板文本发送后台，只上报成功定位的链与地址、监听状态和匿名连接 ID。采集码是一次性绑定凭据，后台只保存 SHA-256 摘要；绑定后插件使用随机会话令牌。

## 公开来源

1. Chrome for Developers — Offscreen API：<https://developer.chrome.com/docs/extensions/reference/api/offscreen>
2. Chrome for Developers — Clipboard API 权限：<https://developer.chrome.com/docs/extensions/reference/api/clipboard>
3. MDN — Clipboard API 与权限模型：<https://developer.mozilla.org/en-US/docs/Web/API/Clipboard_API>
4. Solana 官方文档 — Accounts / Public Keys：<https://solana.com/docs/core/accounts>
5. Ethereum 官方文档 — Accounts：<https://ethereum.org/en/developers/docs/accounts/>
6. GMGN 官网：<https://gmgn.ai/>；教程与数据说明：<https://docs.gmgn.ai/>

GMGN 的内部 API、链 slug 和页面结构可能变化；本工具通过公开 URL 构造完成跳转，不模拟登录、不抓取私有接口，并在 README 中保留可调整点。

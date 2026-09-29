# Meme Toolkit 研究记录

GMGN 的公开代币页面使用 `/sol/token/<address>`、`/bsc/token/<address>`、`/base/token/<address>` 和 `/robinhood/token/<address>` 路径。插件只构造公开 URL，不模拟登录、不交易、不签名，也不调用私有接口。

Chrome Extensions 的系统剪贴板读取需要 `clipboardRead` 权限。Manifest V3 的 Offscreen 页面没有前台焦点，`navigator.clipboard.readText()` 可能被浏览器拒绝；插件使用扩展权限允许的 DOM 粘贴读取，再以 Clipboard API 回退。用户必须先点击“开启读取”，关闭弹窗后才保持轮询。

原始剪贴板文本只在插件本地处理，不上传后台。工具箱首页与下载服务不保存插件运行数据。

参考：

1. Chrome for Developers — Offscreen API：<https://developer.chrome.com/docs/extensions/reference/api/offscreen>
2. Chrome for Developers — Clipboard API：<https://developer.chrome.com/docs/extensions/reference/api/clipboard>
3. MDN — Clipboard API：<https://developer.mozilla.org/en-US/docs/Web/API/Clipboard_API>
4. GMGN 官网：<https://gmgn.ai/>

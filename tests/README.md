# 扩展回归验证

单元回归（Node 22，无额外依赖）：

```bash
node --test tests/extension.test.cjs
```

真实浏览器测试使用 Chromium 完整浏览器、Xvfb 和 `xclip`。不会替换 Clipboard API、伪造复制事件或直接把 CA 发给后台。绑定请求经过隔离的真实 FastAPI；GMGN 通过 Chrome 标签页实际 URL 验证，不依赖站点完成加载或代币真实存在。

```bash
docker compose build meme
docker build -t meme-extension-qa:local -f tests/Dockerfile .
docker run -d --rm --name meme-extension-test-api --tmpfs /app/data \
  -p 127.0.0.1:18998:8000 meme-meme
mkdir -p /tmp/meme-qa-results
docker run --rm --init --network host \
  -v "$PWD/extension:/extension:ro" \
  -v "$PWD/tests/extension.e2e.cjs:/qa/e2e.cjs:ro" \
  -v /tmp/meme-qa-results:/results \
  meme-extension-qa:local node /qa/e2e.cjs
docker rm -f meme-extension-test-api
```

基础镜像 `opc-browser-qa:local` 是本机已有 Playwright QA 镜像。测试使用端口 18998（隔离 API）与 19000（复制页面），单次串行执行。数据库使用 tmpfs；不会生成生产采集码或改动生产绑定。截图写入 `/tmp/meme-qa-results/popup.png`。

覆盖实际绑定、开启前已复制的 CA、关闭弹窗后的系统复制、网页复制按钮、Ctrl+C、去重、再次复制相同 CA、默认链、Solana、复用标签页、暂停/恢复、浏览器重启与扩展重载。失败路径另由单元测试覆盖，包括权限拒绝、跳转重试和后台上报超时。

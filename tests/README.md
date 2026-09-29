# 扩展回归验证

```bash
node --test tests/extension.test.cjs
```

真实浏览器回归使用 Chromium、Xvfb 和 `xclip`，覆盖系统剪贴板、网页复制按钮、Ctrl+C、弹窗关闭、去重、暂停/恢复、浏览器重启、扩展重载和图标可见性。测试不需要采集码或后台登录，所有 CA 只在本地浏览器中流转。

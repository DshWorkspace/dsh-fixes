# <img src="assets/fixes-icon.svg" width="30" height="30" alt=""> DSH Fixes

修复 DeepSeek Harness Web 和 Codex 模式中使用原生组件的三个问题。

- 粘贴多行文字后，末尾空行会立即显示，使用输入法时输入框高度保持稳定。
- Firefox 自动折行处可以正常按 Backspace 删除前一个字符。
- Firefox 会话计时和工具状态保留扫光动画，避免文字重影。

已验证 DSH Web `0.2.3-alpha.3` 和 `0.3.0-rc.2`（Firefox 132、Chromium 131），以及 `0.3.0-rc.2` 的 Codex 模式（Firefox 162、Chromium 131）。

从 `dsh-firefox-shimmer` 迁移请看[安装指南](manual/安装指南.md)。

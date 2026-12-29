# <img src="assets/fixes-icon.svg" width="30" height="30" alt=""> DSH Fixes

修复 DeepSeek Harness Web 的显示与交互问题，支持 Codex 模式。

- 点编辑即可把排队消息撤回到空闲的主输入框，撤回期间可直接修改，确认后自行发送。已有草稿或关闭此选项时仍在行内编辑。
- 插件的组件列表和配置页不再重复显示相同的技术名称。技术名称跟随 DSH 的代码字体设置，描述使用正文字体。
- 在路径等含 `/` 的正文后继续打字时，没有匹配项的命令菜单不再反复闪现。
- 粘贴多行文字后，末尾空行会立即显示，使用输入法时输入框高度保持稳定。
- Firefox 自动折行处可以正常按 Backspace 删除前一个字符。
- Firefox 会话计时和工具状态保留扫光动画，避免文字重影。

兼容 DSH `0.3.x` 和 `0.4.x`。已验证以下环境。

- DSH Web `0.3.0-rc.2`、`0.4.0-rc.1`（Firefox 132、Chromium 131）。
- Codex 模式下的队列编辑已验证 DSH `0.3.0-rc.2`（Firefox 132）和 `0.4.0-rc.1`（Chromium 131）。
- DSH `0.3.0-rc.2` 的 Codex 模式输入和动画修复（Firefox 132、162 和 Chromium 131）。

从 `dsh-firefox-shimmer` 迁移请看[安装指南](manual/安装指南.md)。

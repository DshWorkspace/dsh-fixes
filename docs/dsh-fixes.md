# DSH Fixes

在原 Firefox Shimmer 仓库延续开发，沿用现有 Web 插件入口和构建流程。包名和 DSH 插件 ID 统一为 `dsh-fixes`，保留仓库历史、旧标签和本地目录。旧包用户需要卸载 `dsh-firefox-shimmer` 后再安装新包。GitHub 仓库和工作区跟踪项同步改为 `dsh-fixes`。新包先以 `0.2.0-rc.0` 发布至 npm 的 `next`，再由 `DshWorkspace/dsh-fixes` 的 `build.yml` 通过 Trusted Publishing 发布正式版。

## 修复范围

- **粘贴换行**。DSH 将整段粘贴内容放入一个文本节点。若末尾是换行，Lexical 在输入法预编辑时追加的占位字符会让末行突然出现。所有浏览器都按原生编辑器的独立换行节点处理多行粘贴，与 Shift+Enter 一致。保留用户粘贴的末尾空行、连续空行和制表符，选字和取消时高度都应稳定。
- **Firefox 退格**。上一行末尾和下一行开头可以共用一个文本偏移量。Lexical 重设光标后，第一次向后移动可能只改变光标显示位置。普通文本的折叠光标执行退格时，若在文本节点内未能移过字符，沿用浏览器的字符边界再移动一次。一次按键只删除一个字符。保留原生选区删除、组合输入、快捷键、引用和命令的处理。
- **Firefox 扫光**。沿用[现有 TextShimmer 修复](text-shimmer.md)，保留原生配色、动画节奏和减少动态效果偏好。

## 编辑器接入

通过 `conversation.input.overlay` 跟随会话输入框装卸，沿用 `conversation.input.for` 返回的会话实例和 DSH 自带的 Lexical。组件不渲染界面。DSH 和 Codex 共用这条路径。

- 粘贴时由 DSH 处理输入锁、附件和占位符清理。只在带有 `paste` 标签的事务内用节点变换拆开 LF 和 CRLF，保留原来的撤销边界与选区。
- Firefox 在命令和引用处理之后接入 `DELETE_CHARACTER_COMMAND`。先执行 Lexical 的字符删除，若文本位置不变，直接从浏览器当前光标继续向后移动。重新调用 Lexical 的移动方法会重设光标，再次卡在折行处。

DSH 没有公开导出同一份 Lexical 的节点类和命令对象，插件从编辑器的内部注册表获取它们。升级 DSH 时需核对会话的 `editor`、节点与命令注册表、粘贴标签和当前事务的选区。各项修复独立注册，卸载时清理。

## 验证

安装开发依赖和 Playwright 对应的 Firefox、Chromium 后运行 `npm test`。可用 `DSH_BIN` 指定 DSH 可执行文件。测试在隔离的 Web Profile 安装本地包，使用回环地址的模拟模型验证扫光，覆盖会话切换、插件停用和重启、多行粘贴、撤销、折行退格和选区删除。Chromium 通过输入法预编辑验证高度与草稿。Codex 模式使用单独的隔离实例验收。

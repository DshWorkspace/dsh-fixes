import './code-font.module.css'
import css from './shimmer.css'
import { installComposerFixes } from './composer.js'
import { installPluginRowFix } from './plugin-rows.js'
import { installQueueEditing } from './queue.jsx'
import { installSettings } from './settings.js'
import { installSlashMenuFix } from './slash-menu.js'
import { installTitleRename } from './title-rename.jsx'

/** 各浏览器共用输入栏、命令菜单和插件列表修复，Firefox 额外修复软折行退格和文字扫光。 */
export function apply(ctx, config) {
  const firefox = CSS.supports('-moz-appearance', 'none')
  ctx.inject(['slots'], installPluginRowFix)
  ctx.inject(['slots'], installSlashMenuFix)
  ctx.inject(['slots', 'conversation', 'sessions'], scope => installComposerFixes(scope, firefox))
  ctx.inject(['slots', 'locale'], scope => {
    const { queue, rename } = installSettings(scope, config)
    scope.inject(['conversation', 'sessions'], child => installQueueEditing(child, queue))
    scope.inject(['contextMenus', 'uiWorkspace'], child => installTitleRename(child, rename))
  })
  if (!firefox) return

  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
    return () => style.remove()
  }, 'dsh-fixes: TextShimmer')
}

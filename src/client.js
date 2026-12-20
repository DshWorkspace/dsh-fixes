import css from './shimmer.css'
import { installComposerFixes } from './composer.js'

/** 各浏览器共用粘贴修复，Firefox 额外修复软折行退格和文字扫光。 */
export function apply(ctx) {
  const firefox = CSS.supports('-moz-appearance', 'none')
  ctx.inject(['slots', 'conversation', 'sessions'], scope => installComposerFixes(scope, firefox))
  if (!firefox) return

  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
    return () => style.remove()
  }, 'dsh-fixes: TextShimmer')
}

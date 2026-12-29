import { createElement } from 'react'

// 管理页用的 --dsw-font-mono 未接入主题。只让技术标识跟随 DSH 的代码字体设置。
const codeFont = '{ font-family: var(--ds-font-family-code); }'

/** 列表中标题可以是按钮或纯文本，紧随其后的描述误用了标识的等宽字体。 */
function bundleStyles(name, rows) {
  const list = `[data-plugin-detail="${CSS.escape(name)}"] [data-plugin-rows]`
  const main = `${list} [data-plugin-row] > div > div`
  const fonts = `${main} > :is(button, span) + span { font-family: inherit; }
    ${main} > code ${codeFont}`
  // 原生列表已跳过与标题相同的标识。只有行 ID 和模块名都渲染时才会出现相邻的 code。
  const duplicates = rows.filter(row => row.rowId === row.moduleName)
    .map(row => `[data-plugin-row="${CSS.escape(row.entryId ?? row.rowId)}"]`)
  if (!duplicates.length) return fonts
  return fonts + `${list} :is(${duplicates.join(',')}) code + code { display: none; }`
}

/** 配置页在标题后按顺序显示行 ID、模块名和描述。只有行 ID 会被原生标题去重。 */
function rowStyles(name, row, resolveText) {
  if (!row) return ''
  const detail = `[data-plugin-row-detail="${CSS.escape(name + '#' + row.rowId)}"]`
  const heading = `${detail} > div:not([data-plugin-config]) > div:has(> h3)`
  const fonts = `${heading} ~ p:not(:last-child) > code ${codeFont}`
  const title = row.meta?.title === undefined ? row.moduleName : resolveText(row.meta.title)
  if (row.moduleName !== row.rowId && row.moduleName !== title) return fonts
  const rowId = title === row.rowId ? '' : 'p:has(> code) + '
  return fonts + `${heading} + ${rowId}p:has(> code) { display: none; }`
}

function PluginRowFix({ subject, usePluginManager, resolveText }) {
  const name = subject.pkg?.name
  const rows = usePluginManager(state => state.packages.find(pkg => pkg.name === name)?.rows)
  if (!rows) return null
  const css = subject.kind === 'bundle'
    ? bundleStyles(name, rows)
    : rowStyles(name, rows.find(row => row.rowId === subject.row.rowId), resolveText)
  return css ? createElement('style', null, css) : null
}

/** 详情插槽缺少已加载组件的 entryId 和本地化标题，复用管理页的快照和文本解析器。 */
export function installPluginRowFix(ctx) {
  const name = 'plugins.detail.section'
  ctx.slots.inject(name, () => {
    const entry = ctx.slots.entries('main').find(item => item.options.key === 'plugins')
    const manager = entry?.inject()
    if (!manager?.hooks.pluginManager) return
    return ctx.slots.register({
      name, id: 'dsh-fixes',
      inject: () => ({ hooks: { pluginManager: manager.hooks.pluginManager }, resolveText: manager.resolveText }),
    }, PluginRowFix)
  })
}

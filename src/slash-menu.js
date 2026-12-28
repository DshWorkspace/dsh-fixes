const overlay = 'conversation.input.overlay'
const closed = { open: false, hit: null, generation: 0, groups: [], highlight: null }

/** 只过滤菜单视图的快照。控制器仍用原始状态追踪光标、取消请求和处理按键。 */
function visibleMenu(menu) {
  return {
    subscribe: listener => menu.subscribe(listener),
    getSnapshot() {
      const state = menu.getSnapshot()
      // 保留裸 /、加号菜单和细化查询时已有的候选，只跳过空的加载画面。
      if (state.hit?.trigger === '/' && state.hit.query && !state.groups.some(group => group.items.length)) return closed
      return state
    },
  }
}

/** DSH 按插槽条目缓存每个会话的注入结果。以同 ID 覆盖原生条目，停用后自动恢复。 */
export function installSlashMenuFix(ctx) {
  let current
  let unregister
  function sync() {
    const entry = ctx.slots.entries(overlay).find(({ options }) =>
      options.id === 'slash-menu' && (options.priority ?? 0) === 0)
    if (entry === current) return
    current = entry
    unregister?.()
    if (!entry) return
    unregister = ctx.slots.register({
      ...entry.options, name: overlay, priority: -1, locale: entry.locale,
      inject(sessionId) {
        const props = entry.inject(sessionId)
        return { ...props, menu: visibleMenu(props.menu) }
      },
    }, entry.component)
  }
  ctx.on('slots/changed', name => { if (name === overlay) sync() })
  sync()
}

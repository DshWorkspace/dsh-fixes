window.__ModuleLoader__.load({
  id: 'fixture-parts',
  factory: require => ({
    inject: ['slots'],
    apply(ctx) {
      // 模拟聚合模式下后加载的会话来源，跨插件启停保留它拿到的输入栏。
      const { createElement } = require('react')
      window.wrapFixtureComposer = () => {
        const entry = ctx.slots.entries('conversation.composer.bar').find(item => item.children?.['conversation.input.attachments'])
        const Previous = entry.component
        const wrapped = props => createElement(Previous, {
          ...props, accessory: createElement('span', { 'data-fixture-bar': '' }, props.accessory),
        })
        entry.component = wrapped
        ctx.effect(() => () => { if (entry.component === wrapped) entry.component = Previous })
      }
      ctx.effect(() => () => { delete window.wrapFixtureComposer })
      const name = 'plugins.row.config'
      ctx.slots.inject(name, function* () {
        for (const id of ['fixture-parts', 'alias', 'Example']) {
          yield ctx.slots.register({ name, key: 'fixture-parts#' + id }, () => 'Fixture settings')
        }
      })
    },
  }),
})

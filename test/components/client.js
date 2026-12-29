window.__ModuleLoader__.load({
  id: 'fixture-parts',
  factory: () => ({
    inject: ['slots'],
    apply(ctx) {
      const name = 'plugins.row.config'
      ctx.slots.inject(name, function* () {
        for (const id of ['fixture-parts', 'alias', 'Example']) {
          yield ctx.slots.register({ name, key: 'fixture-parts#' + id }, () => 'Fixture settings')
        }
      })
    },
  }),
})

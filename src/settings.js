import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import { createElement as h, useSyncExternalStore } from 'react'

const name = 'dsh-fixes'
const display = 'settings.general.group.display.item'
const labels = {
  zh: {
    title: '在主输入框编辑排队消息', error: '无法保存排队消息编辑设置。',
    description: '主输入框已有草稿、附件或正在使用命令时，仍在队列行内编辑。',
  },
  en: {
    title: 'Edit queued messages in the main input', error: 'Could not save the queue editing preference.',
    description: 'Edit inline when the main input already has a draft, attachments, or an active command.',
  },
}

function Settings({ view, preference, rows, t }) {
  const checked = useSyncExternalStore(preference.subscribe, preference.getSnapshot)
  const Row = useSyncExternalStore(rows.subscribe, rows.getSnapshot)
  if (view === 'summary') return t('title')
  if (!Row) return h('label', null, t('title'), ' ', h(Switch, { label: t('title'), checked, onChange: preference.set }))
  // 借用通用设置中的原生开关行，读写只连接本插件的浏览器偏好。
  return h(Row, {
    useDeveloperTools: select => select(checked),
    setEnabled: async value => preference.set(value),
    t: key => t(key.split('.')[1]),
  })
}

export function installSettings(ctx) {
  const preference = createSnapshotStore(true, { persist: { name: 'dsh.fixes.queue-in-composer' } })
  ctx.effect(() => ctx.locale.register(name, labels))
  const rows = {
    subscribe: listener => ctx.slots.subscribe(display, listener),
    getSnapshot: () => ctx.slots.entries(display).find(row => row.options.id === 'developer-tools')?.component,
  }
  // 组合包只显示组件详情入口，独立安装则使用整包详情。
  ctx.slots.inject('plugins.bundle.config', () => ctx.inject(['remote.pluginManager'], async scope => {
    const bundles = await scope.get('remote.pluginManager').listBundles({ names: ['dsh-workspace'] })
    const owner = bundles.ok && bundles.value.find(pkg => pkg.enabled &&
      pkg.rows.some(row => row.rowId === name && row.moduleName === name))
    scope.slots.register({
      name: owner ? 'plugins.row.config' : 'plugins.bundle.config',
      key: owner ? owner.name + '#' + name : name, locale: name,
      inject: () => ({ preference, rows }),
    }, Settings)
  }).dispose)
  return preference
}

import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import { createElement as h, useSyncExternalStore } from 'react'

const name = 'dsh-fixes'
const display = 'settings.general.group.display.item'
const labels = {
  zh: {
    withdrawing: '正在撤回，可继续编辑。确认后才能发送。',
    backupFailed: '未能完整备份，未发起撤回。请核对原消息和附件。',
    changed: '原消息已变化或已被领取，请核对队列和历史，避免重复发送。',
    unknown: '撤回结果未确认，请核对队列和历史，避免重复发送。',
    storage: '草稿备份未能更新，请保留当前页面。',
    unsupported: '此消息有无法转入草稿的内容，仍在队列中编辑。',
    conflict: '另有撤回的草稿，当前输入已保留。',
    merge: '追加到当前草稿', reviewed: '已核对，保留草稿',
    title: '在主输入框编辑排队消息', error: '无法保存排队消息编辑设置。',
    description: '点编辑将消息撤回到主输入框，重新排队时放到队尾。已有草稿时仍在行内编辑。',
  },
  en: {
    withdrawing: 'Withdrawing… Keep editing. Sending is available after confirmation.',
    backupFailed: 'Backup failed. Withdrawal was not requested. Check the message and attachments.',
    changed: 'The original message changed or was taken. Check the queue and history before sending.',
    unknown: 'Withdrawal unconfirmed. Check the queue and history before sending.',
    storage: 'Could not update the draft backup. Keep this page open.',
    unsupported: 'Some content cannot be moved to the main input. Edit inline instead.',
    conflict: 'A withdrawn draft is also available. Your current input was kept.',
    merge: 'Append to draft', reviewed: 'Checked, keep draft',
    title: 'Edit queued messages in the main input', error: 'Could not save the queue editing preference.',
    description: 'Withdraw to the main input. Queueing again moves it to the end. Existing drafts keep editing inline.',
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

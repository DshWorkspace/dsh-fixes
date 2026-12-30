import { Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import { createElement as h, useState, useSyncExternalStore } from 'react'
import css from './settings.module.css'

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
    summary: '顶栏重命名与排队消息编辑',
    rename: '重命名会话',
    'rename.title': '单击顶栏会话标题重命名',
    'rename.description': '悬停时显示下划线和编辑图标，单击打开重命名弹窗。',
    'rename.error': '无法保存顶栏重命名设置。',
    'queue.title': '在主输入框编辑排队消息', 'queue.error': '无法保存排队消息编辑设置。',
    'queue.description': '点编辑将消息撤回到主输入框，重新排队时放到队尾。已有草稿时仍在行内编辑。',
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
    summary: 'Session title and queued message editing',
    rename: 'Rename session',
    'rename.title': 'Rename sessions by clicking the header title',
    'rename.description': 'Show an underline and pencil on hover. Click to open the rename dialog.',
    'rename.error': 'Could not save the session rename preference.',
    'queue.title': 'Edit queued messages in the main input', 'queue.error': 'Could not save the queue editing preference.',
    'queue.description': 'Withdraw to the main input. Queueing again moves it to the end. Existing drafts keep editing inline.',
  },
}

function Preference({ checked, change, disabled, Row, t }) {
  const [failed, setFailed] = useState(false)
  // 原生行通过拒绝的 Promise 呈现保存错误。
  async function setEnabled(value) {
    if (!await change(value)) throw new Error(t('error'))
  }
  if (Row && !disabled) return h(Row, {
    useDeveloperTools: select => select(checked), setEnabled,
    t: key => t(key.split('.')[1]),
  })
  return h('label', null, t('title'), ' ', h(Switch, {
    label: t('title'), checked, disabled,
    onChange: value => { setFailed(false); setEnabled(value).catch(() => setFailed(true)) },
  }), failed && h('span', { role: 'alert' }, t('error')))
}

function Settings({ view, usePreferences, change, rows, t }) {
  const Row = useSyncExternalStore(rows.subscribe, rows.getSnapshot)
  const { status, value, writable } = usePreferences(state => state)
  if (view === 'summary') return t('summary')
  if (status !== 'ready') return null
  return h('div', { className: css.fixPreferences }, ['rename', 'queue'].map(key => h(Preference, {
    key, checked: value[key], disabled: !writable, Row,
    change: next => change(key, next), t: field => t(key + '.' + field),
  })))
}

export function installSettings(ctx, config) {
  ctx.effect(() => ctx.locale.register(name, labels))
  const rows = {
    subscribe: listener => ctx.slots.subscribe(display, listener),
    getSnapshot: () => ctx.slots.entries(display).find(row => row.options.id === 'developer-tools')?.component,
  }
  // 组合包只显示组件详情入口，独立安装则使用整包详情。
  ctx.slots.inject('plugins.bundle.config', () => ctx.inject(['remote.pluginManager', 'configForms'], async scope => {
    const bundles = await scope.get('remote.pluginManager').listBundles({ names: ['@lingsamuel/dsh-workspace', 'dsh-workspace'] })
    const owner = bundles.ok && bundles.value.find(pkg => pkg.enabled &&
      pkg.rows.some(row => row.rowId === name && row.moduleName === name))
    const preferences = scope.configForms.get(name)
    scope.slots.register({
      name: owner ? 'plugins.row.config' : 'plugins.bundle.config',
      key: owner ? owner.name + '#' + name : name, locale: name,
      inject: () => ({ hooks: { preferences }, change: (key, value) => preferences.set(key, value), rows }),
    }, Settings)
  }).dispose)
  // 编辑和改名也在没有设置页的客户端生效，直接订阅行配置。
  const source = field => ({ getSnapshot: () => field.get(), subscribe: fn => field.subscribe(fn) })
  return { rename: source(config.rename), queue: source(config.queue) }
}

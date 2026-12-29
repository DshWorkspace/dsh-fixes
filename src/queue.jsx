import { QueueDock } from '@deepseek-ai/dsh-client-ui-conversation/src/client/queue/QueueDock.tsx'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { useMemo, useSyncExternalStore } from 'react'
import { createQueueEditor } from './queue-edit.js'

const dock = 'conversation.input.dock'
const bar = 'conversation.composer.bar'
const empty = createSnapshotStore(null)

/** 队列行负责呈现原生按钮。已有专属队列视图的来源继续绘制自己的附件和操作。 */
function Queue({ editor, native: Native, ...props }) {
  const editing = useSyncExternalStore(editor.subscribe, editor.getSnapshot)
  const hasText = Boolean(props.input.draft.trim())
  const policy = props.queueComposer
  const Dock = policy ? Native : QueueDock
  return <Dock {...props}
    editInComposer={(id, text, attachments) => editor.begin(id, text, attachments, policy)}
    composerEdit={editing && { id: editing.id, busy: editing.busy, hasText, save: () => editor.save(), cancel: editor.cancel }} />
}

/** 只替换最终提交，原编辑器仍负责选区、候选菜单、输入法和 Shift+Enter。 */
function QueueBar({ native: Native, editor = empty, ...props }) {
  const editing = useSyncExternalStore(editor.subscribe, editor.getSnapshot)
  const head = props.useProjection('inbox', value => editing && value?.['next-turn']?.[0]?.id)
  const ready = props.useSession(state => editing?.policy?.canResume(state))
  const allowed = props.useAccess('session/resumeQueue') !== false
  const resume = ready && allowed && editing.id === head
  const { keyboard, t } = props
  const editKeyboard = useMemo(() => editing && new Proxy(keyboard, {
    get(target, key) {
      if (key === 'submit' || key === 'steerQueue') return () => editor.save(resume)
      if (key === 'arbitrate') return (action, composing) => {
        const outcome = target.arbitrate(action, composing)
        if (action !== 'escape' || composing || outcome !== 'pass') return outcome
        editor.cancel()
        return 'consumed'
      }
      const value = target[key]
      return typeof value === 'function' ? value.bind(target) : value
    },
  }), [keyboard, editor, editing, resume])
  if (!editing) return <Native {...props} />
  return <Native {...props} keyboard={editKeyboard} disabled={props.disabled || editing.busy}
    addFiles={undefined} toggleCommandMenu={undefined} resumeQueue={undefined}
    t={(key, ...args) => {
      if (key === 'input.send' || key.startsWith('input.send.')) return resume ? editing.policy.resumeLabel() : t('queue.save')
      if (key === 'placeholder.steerQueue') return t('queue.edit')
      return t(key, ...args)
    }} />
}

export function installQueueEditing(ctx, enabled) {
  const editors = new WeakMap()
  function editorFor(sessionId) {
    if (sessionId === undefined) return
    const binding = ctx.sessions.binding(sessionId)
    if (!binding) return
    if (!editors.has(binding)) editors.set(binding, createQueueEditor(binding, enabled, ctx))
    return editors.get(binding)
  }

  // 输入栏持有所有子插槽，不能重新声明。保留原条目和 inject，只装饰渲染组件。
  ctx.effect(() => {
    let current
    let restore
    function sync() {
      const entry = ctx.slots.entries(bar).find(item => item.children?.['conversation.input.attachments'])
      if (entry === current) return
      restore?.()
      current = entry
      if (!entry) return
      const Native = entry.component
      const component = props => <QueueBar {...props} native={Native} editor={editorFor(props.sessionId)} />
      entry.component = component
      restore = () => { if (entry.component === component) entry.component = Native }
    }
    const stop = ctx.slots.subscribe(bar, sync)
    sync()
    return () => { stop(); restore?.() }
  })

  let current
  let unregister
  function sync() {
    const entry = ctx.slots.entries(dock).find(item => item.options.id === 'queue' && !item.options.priority)
    if (entry === current) return
    current = entry
    unregister?.()
    if (!entry) return
    unregister = ctx.slots.register({
      ...entry.options, name: dock, priority: -1, locale: entry.locale,
      inject: (id, ...args) => ({ ...entry.inject(id, ...args), editor: editorFor(id) }),
    }, ({ editor, ...props }) => {
      // 已自行接管编辑的旧插件和禁止编辑的队列沿用其原组件。
      const Native = entry.component
      if (!editor || props.queueEditor || props.queueComposer === false) return <Native {...props} />
      return <Queue {...props} editor={editor} native={Native} />
    })
  }
  ctx.on('slots/changed', name => { if (name === dock) sync() })
  sync()
}

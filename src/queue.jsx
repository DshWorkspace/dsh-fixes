import { QueueDock } from '@deepseek-ai/dsh-client-ui-conversation/src/client/queue/QueueDock.tsx'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useLayoutEffect, useSyncExternalStore } from 'react'
import { forgetReferences, rememberReferences } from './queue-references.js'
import { createQueueEditor } from './queue-edit.js'

const dock = 'conversation.input.dock'
const bar = 'conversation.composer.bar'
const empty = createSnapshotStore(null)

/** 来源提供可恢复的原始输入和附件。旧版只支持原位更新时继续使用其行内编辑。 */
function Queue({ editor, native: Native, ...props }) {
  const pending = useSyncExternalStore(editor.subscribe, editor.getSnapshot)
  const policy = props.queueComposer
  const rows = props.useProjection('inbox', value => value?.['next-turn'])
  useLayoutEffect(() => { void editor.open(policy) }, [editor, policy])
  useLayoutEffect(() => {
    if (rows) forgetReferences(props.sessionId, rows)
  }, [props.sessionId, rows])
  const Dock = policy ? Native : QueueDock
  return <Dock {...props} editInComposer={editor.begin}
    withdrawingId={pending?.phase === 'withdrawing' ? pending.id : undefined} />
}

/** 撤回时输入栏仍可编辑，只有发送入口暂时不可用。 */
function QueueBar({ native: Native, editor = empty, translate, ...props }) {
  const pending = useSyncExternalStore(editor.subscribe, editor.getSnapshot)
  if (!pending) return <Native {...props} />
  const waiting = pending.phase === 'withdrawing'
  return <Native {...props} resumeQueue={undefined}
    useAccess={name => {
      const access = props.useAccess(name)
      return name === 'session/prompt' ? false : access
    }}
    accessory={<>{props.accessory}<span role="status">{translate(pending.phase)}</span>
      {!waiting && <Button size="sm" variant="outline" onClick={editor.acknowledge}>
        {translate(pending.phase === 'conflict' ? 'merge' : 'reviewed')}
      </Button>}</>} />
}

/** 输入栏持有所有子插槽，保留原条目和 inject，只装饰渲染组件。 */
function wrapQueueBar(entry, editorFor, translate) {
  const Native = entry.component
  const component = props => editorFor
    ? <QueueBar {...props} native={Native} editor={editorFor(props.sessionId)} translate={translate} />
    : <Native {...props} />
  entry.component = component
  return () => {
    // 后加载的插件可能仍持有这个组件。切断旧作用域，让保留的引用直接渲染原输入栏。
    editorFor = translate = undefined
    if (entry.component === component) entry.component = Native
  }
}

export function installQueueEditing(ctx, enabled) {
  const translate = ctx.locale.bind('dsh-fixes')
  ctx.effect(() => rememberReferences(ctx, enabled))
  const editors = new WeakMap()
  function editorFor(sessionId) {
    if (sessionId === undefined) return
    const binding = ctx.sessions.binding(sessionId)
    if (!binding) return
    if (!editors.has(binding)) editors.set(binding, createQueueEditor(binding, enabled, ctx, translate))
    return editors.get(binding)
  }

  ctx.effect(() => {
    let current
    let restore
    function sync() {
      const entry = ctx.slots.entries(bar).find(item => item.children?.['conversation.input.attachments'])
      if (entry === current) return
      restore?.()
      current = entry
      restore = entry && wrapQueueBar(entry, editorFor, translate)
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
      const legacy = (props.queueEditor || props.queueComposer) && !props.queueComposer?.snapshot
      if (!editor || props.queueComposer === false || legacy) return <Native {...props} />
      return <Queue {...props} editor={editor} native={Native} />
    })
  }
  ctx.on('slots/changed', name => { if (name === dock) sync() })
  sync()
}

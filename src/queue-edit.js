import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { serializeDraftPrompt } from '@deepseek-ai/dsh-client-ui-conversation/src/client/input/prompt.ts'

/** 编辑队列时不能让斜杠命令先吃掉 Enter 和空格。保留引用补全和输入法仲裁。 */
function suspendCommands(triggers) {
  const original = Object.getOwnPropertyDescriptor(triggers, 'track')
  const track = triggers.track
  function duringEdit(text, caret, guard, rev) {
    return track.call(this, text, caret, guard.tier === 'plain' ? { ...guard, tier: 'claimed' } : guard, rev)
  }
  Object.defineProperty(triggers, 'track', { configurable: true, value: duringEdit })
  return () => {
    if (triggers.track !== duringEdit) return
    if (original) Object.defineProperty(triggers, 'track', original)
    else Reflect.deleteProperty(triggers, 'track')
  }
}

/** 原消息留在队列，只借用这条会话的空输入框。来源可以补充编辑权限和保存后的队首操作。 */
export function createQueueEditor({ ctx, session }, enabled, owner) {
  const edit = createSnapshotStore(null)
  const inbox = session.projections.faceOf('inbox')
  const rows = () => inbox.getSnapshot()?.['next-turn'] ?? []
  let input
  let triggers
  let cleanup

  function finish(clear) {
    const current = edit.getSnapshot()
    edit.set(null)
    cleanup()
    if (clear) input.setDraft('')
    current.policy?.set(null)
  }

  // 原项被领取、会话释放或插件停用时，不将原文留成一条可能重复发送的新消息。
  function release() {
    const current = edit.getSnapshot()
    if (current) finish(input.state.getSnapshot().draft === current.original)
  }

  function checkTarget() {
    const current = edit.getSnapshot()
    if (!current || current.busy) return
    const state = session.getSnapshot()
    if (state.removed || current.policy?.canEdit(state) === false ||
        !rows().some(row => row.id === current.id)) release()
  }

  function begin(id, original, attachments = [], policy) {
    if (!enabled.getSnapshot() || edit.getSnapshot() || policy?.canBegin() === false) return false
    input = ctx.get('conversation').input.for(ctx)
    const state = input.state.getSnapshot()
    if (state.phase !== 'plain' || state.draft || state.attachmentIds.length || !input.editor.isEditable()) return false
    triggers = ctx.get('inputTriggers').sessionOf(ctx)
    const restore = suspendCommands(triggers)
    const stopQueue = inbox.subscribe(checkTarget)
    const stopSession = session.subscribe(checkTarget)
    // 只在编辑期间保留订阅。正常结束时先清空编辑状态，再撤下两个作用域的清理回调。
    const stopBinding = ctx.effect(() => release)
    const stopPlugin = owner.effect(() => release)
    cleanup = () => { restore(); stopQueue(); stopSession(); stopBinding(); stopPlugin() }
    edit.set({ id, original, attachments, policy, busy: false })
    policy?.set(attachments)
    input.setDraft(original)
    input.focus()
    return true
  }

  /** 只有主动提交暂停的队首才允许继续。异步保存前后都检查同一个 ID。 */
  async function save(resume = false) {
    const current = edit.getSnapshot()
    if (!current || current.busy) return
    const { id, policy } = current
    const atHead = () => policy?.canResume(session.getSnapshot()) && rows()[0]?.id === id
    const start = resume && atHead()
    const { draftRev, draft: body } = input.state.getSnapshot()
    if (!body.trim() && !current.attachments.length) return
    const draft = input.draftSnapshot
    const saving = { ...current, busy: true }
    edit.set(saving)
    try {
      const text = draft.references.length || draft.quotes?.length
        ? await serializeDraftPrompt(draft, (source, ref) => triggers.serializeReference(source, ref, new AbortController().signal))
        : draft.text
      if (edit.getSnapshot() !== saving) return
      const result = await session.updateQueue(id, { kind: 'edit', content: [{ type: 'text', text }] })
      if (edit.getSnapshot() !== saving) return
      if (!result.ok) throw new Error(result.error.message)
      finish(input.state.getSnapshot().draftRev === draftRev)
    } catch (error) {
      if (edit.getSnapshot() !== saving) return
      input.notify('error', error.message)
      edit.set(current)
      checkTarget()
      return
    }
    if (start && atHead()) await policy.resume(id)
  }

  return { subscribe: edit.subscribe, getSnapshot: edit.getSnapshot, begin, save, cancel() {
    const current = edit.getSnapshot()
    if (current && !current.busy) finish(true)
  } }
}

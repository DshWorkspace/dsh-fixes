import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { clearBackup, confirmBackup, createBackup, readBackup, saveWorkingDraft, saveWorkingFiles } from './queue-backup.js'
import { queuedDraft } from './queue-references.js'

/** 撤回期间输入法、粘贴、引用仍由原生编辑器处理。包括其他插件在内的提交都经过同一份会话输入。 */
function blockSubmission(input) {
  // 由输入栏持续显示待确认提示，不记录按键，也不在确认后重放。
  function blocked() {}
  const methods = ['submit', 'steerQueue']
  const descriptors = methods.map(key => Object.getOwnPropertyDescriptor(input, key))
  for (const key of methods) Object.defineProperty(input, key, { configurable: true, value: blocked })
  return () => methods.forEach((key, index) => {
    if (Object.getOwnPropertyDescriptor(input, key)?.value !== blocked) return
    if (descriptors[index]) Object.defineProperty(input, key, descriptors[index])
    else Reflect.deleteProperty(input, key)
  })
}

function draftFiles(conversation, ids) {
  const files = conversation.resolveDraftAttachments(ids)
  if (files.length !== ids.length) throw new Error('Missing draft attachment')
  return files.map(({ file }) => ({ name: file.name, blob: file }))
}

/** 只在用户明确选择合并时追加恢复内容，引用和引文的偏移仍指向对应正文。 */
function appendDraft(before, after) {
  if (!after.text) return before
  const prefix = before.text && before.text + '\n\n'
  const join = key => [...before[key] ?? [], ...(after[key] ?? []).map(item => ({ ...item, offset: item.offset + prefix.length }))]
  return { ...before, text: prefix + after.text, references: join('references'), quotes: join('quotes') }
}

/** 每次点击固定原消息和操作身份。异步任务可以改变交接状态，不能把原文写回正在修改的编辑器。 */
export function createQueueEditor({ ctx, session, sessionId }, enabled, owner, t) {
  const status = createSnapshotStore(null)
  const inbox = session.projections.faceOf('inbox')
  const find = id => inbox.getSnapshot()?.['next-turn']?.find(item => item.id === id)
  const conversation = ctx.get('conversation')
  let input, key, policy, current, unblock, stopInput
  let disposed = false

  function show(phase) {
    if (disposed) return
    if (phase) unblock ??= blockSubmission(input)
    else { unblock?.(); unblock = undefined }
    status.set(phase ? { phase, id: current?.id } : null)
  }

  function dispose() {
    disposed = true
    stopInput?.()
    unblock?.()
  }

  function attach(files) {
    if (!files.length) return
    const drafts = conversation.createDrafts(sessionId, files.map(({ blob, name }) =>
      new File([blob], name, { type: blob.type })), false)
    if (!input.addAttachments(drafts.map(item => item.id))) {
      conversation.releaseDraftAttachments(drafts)
      throw new Error('Draft unavailable')
    }
  }

  // DSH 原生草稿只持久化语义正文。附件按真实文件另存，只有发送成功或用户移除后才释放。
  function follow(entry) {
    let previous = input.state.getSnapshot()
    saveWorkingDraft(entry.token, input.draftSnapshot)
    stopInput = input.state.subscribe(() => {
      const state = input.state.getSnapshot()
      const last = previous
      previous = state
      try {
        if (last.draftRev !== state.draftRev) saveWorkingDraft(entry.token, input.draftSnapshot)
        if (entry.confirmed && state.phase === 'plain' && !state.draft && !state.attachmentIds.length) {
          forget(entry)
        } else if (last.attachmentIds !== state.attachmentIds) {
          const files = draftFiles(conversation, state.attachmentIds)
          void saveWorkingFiles(key, entry.token, files).catch(() => input.notify('error', t('storage')))
        }
      } catch { input.notify('error', t('storage')) }
    })
  }

  function forget(entry) {
    stopInput?.()
    stopInput = undefined
    current = undefined
    void clearBackup(key, entry.token).catch(() => input.notify('error', t('storage')))
  }

  async function ready(entry) {
    saveWorkingDraft(entry.token, input.draftSnapshot)
    await confirmBackup(key, entry.token, input.draftSnapshot)
    if (disposed || current !== entry) return
    delete entry.original
    delete entry.originalFiles
    entry.confirmed = true
    show(null)
    const state = input.state.getSnapshot()
    if (!state.draft && !state.attachmentIds.length) forget(entry)
  }

  function recover(entry, merge) {
    const draft = input.draftSnapshot
    if (!merge && (input.state.getSnapshot().attachmentIds.length || draft.text && draft.text !== entry.draft.text)) {
      show('conflict')
      return
    }
    if (merge || !draft.text) input.setDraft(merge ? appendDraft(draft, entry.draft) : entry.draft)
    attach(entry.files)
    follow(entry)
    if (merge) void saveWorkingFiles(key, entry.token, draftFiles(conversation, input.state.getSnapshot().attachmentIds))
      .catch(() => input.notify('error', t('storage')))
    show(entry.confirmed ? null : 'unknown')
  }

  async function open(source) {
    if (input || disposed) return
    policy = source
    input = conversation.input.for(ctx)
    key = [source?.scope ?? 'dsh', sessionId]
    ctx.effect(() => owner.effect(() => dispose))
    // 会话切回或刷新时，先核对上次交接。不能在附件尚未恢复时提交一个只剩正文的草稿。
    unblock = blockSubmission(input)
    try {
      const revision = input.state.getSnapshot().draftRev
      const record = await readBackup(key)
      if (disposed || current || !record) return
      current = record
      if (input.state.getSnapshot().draftRev !== revision) show('conflict')
      else recover(record, false)
    } catch {
      if (current) show('storage')
      else input.notify('error', t('storage'))
    } finally {
      if (!disposed && !status.getSnapshot()) show(null)
    }
  }

  async function withdraw(entry, row, prepare) {
    try {
      const files = await prepare()
      if (disposed || current !== entry) return
      attach(files)
      const ids = input.state.getSnapshot().attachmentIds
      const all = draftFiles(conversation, ids)
      await createBackup(key, { ...entry, originalFiles: files }, all)
      if (disposed || current !== entry) return
      entry.saved = true
      follow(entry)
      // 首次写入期间也可继续增删附件，撤回前补齐这段时间的变动。
      const latest = input.state.getSnapshot().attachmentIds
      if (ids !== latest) await saveWorkingFiles(key, entry.token, draftFiles(conversation, latest))
      if (disposed || current !== entry) return
    } catch {
      if (!disposed && current === entry) show('backupFailed')
      return
    }
    try {
      // 只比较队列中的原项。用户在等待期间修改、清空或重新输入正文都不会改变撤回目标。
      const latest = find(entry.id)
      if (!latest || JSON.stringify(latest.content) !== JSON.stringify(row.content) || policy?.canBegin() === false) {
        show('changed')
        return
      }
      const result = policy?.withdraw
        ? await policy.withdraw(entry.original)
        : await session.updateQueue(entry.id, { kind: 'remove' })
      if (disposed || current !== entry) return
      if (!result.ok) {
        show(['session/queue-item-not-found', 'session/queue-item-changed'].includes(result.error.code) ? 'changed' : 'unknown')
        return
      }
      await ready(entry)
    } catch { if (current === entry) show('unknown') }
  }

  function begin(id, text, attachments = []) {
    if (!enabled.getSnapshot() || !input || current || disposed || policy?.canBegin() === false) return false
    const row = find(id)
    const state = input.state.getSnapshot()
    if (!row || state.phase !== 'plain' || state.draft || state.attachmentIds.length || !input.editor.isEditable()) return false
    const source = policy?.snapshot(id, attachments)
    if (policy && !source) {
      input.notify('error', t('unsupported'))
      return false
    }
    const body = source?.draft.text ?? text
    const draft = queuedDraft(sessionId, row, body) ?? source?.draft ?? { text: body, references: [] }
    current = { token: randomUUID(), id, original: source?.original ?? row, draft, confirmed: false }
    show('withdrawing')
    input.setDraft(draft)
    input.focus()
    void withdraw(current, row, source?.files ?? (() => []))
    return true
  }

  /** 不以队列行消失推断撤回成功。回执不明时只让用户确认保留草稿，绝不自动提交。 */
  async function acknowledge() {
    const entry = current
    const phase = status.getSnapshot()?.phase
    if (!entry || disposed || !phase || phase === 'withdrawing') return
    try {
      if (phase === 'conflict') recover(entry, true)
      else if (phase === 'backupFailed') {
        if (entry.saved) forget(entry)
        else current = undefined
        show(null)
      } else if (entry.saved || entry.files) {
        if (!stopInput) follow(entry)
        await ready(entry)
      } else { current = undefined; show(null) }
      input.focus()
    } catch { show('storage') }
  }

  return { getSnapshot: status.getSnapshot, subscribe: status.subscribe, begin, open, acknowledge }
}

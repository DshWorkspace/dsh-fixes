import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import 'fake-indexeddb/auto'
import { readBackup } from '../src/queue-backup.js'

function store(value) {
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    set(next) { value = next; for (const fn of listeners) fn() },
  }
}

// 客户端的快照服务由 DSH Web 注入，这里仅替换订阅容器。备份使用真实的 IndexedDB 事务接口。
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name !== '@deepseek-ai/dsh-client-store') return next(name, context)
    return { url: 'data:text/javascript,' + encodeURIComponent('export const createSnapshotStore = ' + store), shortCircuit: true }
  },
})
const { createQueueEditor } = await import('../src/queue-edit.js')
hooks.deregister()
const storage = new Map()
Object.defineProperty(globalThis, 'localStorage', { value: {
  setItem: (key, value) => storage.set(key, value),
  getItem: key => storage.get(key) ?? null,
  removeItem: key => storage.delete(key),
} })

const original = { id: 'A', content: [{ type: 'text', text: '原文' }] }
const attachment = { name: '文档.txt', blob: new Blob(['不可丢失']) }
const changed = { text: '修改 @path', references: [
  { offset: 3, length: 5, source: 'reference', ref: '@path', clipboardText: '@path', label: 'path', appearance: 'file' },
] }

async function setup(t, { id = crypto.randomUUID(), files = async () => [], draft = { text: '', references: [] } } = {}) {
  const state = store({ draft: draft.text, draftRev: 0, phase: 'plain', attachmentIds: [] })
  const inbox = store({ 'next-turn': [original] })
  const drafts = new Map()
  const input = {
    state, editor: { isEditable: () => true }, draftSnapshot: draft, focus: t.mock.fn(), notify: t.mock.fn(),
    submit: t.mock.fn(), steerQueue: t.mock.fn(),
    setDraft(next) {
      this.draftSnapshot = next
      state.set({ ...state.getSnapshot(), draft: next.text, draftRev: state.getSnapshot().draftRev + 1 })
    },
    addAttachments(ids) {
      state.set({ ...state.getSnapshot(), attachmentIds: [...state.getSnapshot().attachmentIds, ...ids] })
      return true
    },
  }
  const conversation = { input: { for: () => input }, resolveDraftAttachments: ids => ids.map(key => drafts.get(key)),
    createDrafts(sessionId, files) {
      assert.equal(sessionId, id)
      return files.map(file => {
        const item = { id: crypto.randomUUID(), file }
        drafts.set(item.id, item)
        return item
      })
    } }
  const pending = Promise.withResolvers()
  const request = Promise.withResolvers()
  const session = { projections: { faceOf: () => inbox }, updateQueue: t.mock.fn((id, action) => {
    request.resolve({ id, action })
    return pending.promise
  }) }
  const stops = new Set()
  function dispose() { for (const stop of stops) stop() }
  t.after(dispose)
  const ctx = { get: () => conversation, effect(install) { const stop = install(); stops.add(stop); return stop } }
  const editor = createQueueEditor({ ctx, session, sessionId: id }, store(true), ctx, key => key)
  await editor.open({ scope: 'test', canBegin: () => true, snapshot: () => ({
    original, draft: { text: '原文', references: [] }, files,
  }) })
  async function wait(phase) {
    const done = Promise.withResolvers()
    const check = () => { if (editor.getSnapshot()?.phase === phase) done.resolve() }
    const stop = editor.subscribe(check)
    check()
    await done.promise
    stop()
  }
  return { id, input, editor, inbox, drafts, pending, request: request.promise, session, dispose, wait,
    saved: () => readBackup(['test', id]) }
}

test('不等附件和撤回回执即可编辑，原稿与修改分离，队列推送早到不会解除发送保护', async t => {
  const files = Promise.withResolvers()
  const c = await setup(t, { files: () => files.promise })
  const send = c.input.submit
  assert.equal(c.editor.begin('A', '原文'), true)
  assert.equal(c.input.draftSnapshot.text, '原文')
  assert.equal(c.input.focus.mock.callCount(), 1)
  c.input.setDraft(changed)
  c.input.submit()
  assert.equal(send.mock.callCount(), 0)
  assert.equal(c.session.updateQueue.mock.callCount(), 0)
  files.resolve([attachment])
  assert.deepEqual(await c.request, { id: 'A', action: { kind: 'remove' } })
  const saved = await c.saved()
  assert.deepEqual(saved.original, original)
  assert.deepEqual(saved.draft, changed)
  assert.equal(await saved.originalFiles[0].blob.text(), '不可丢失')
  c.inbox.set({ 'next-turn': [] })
  c.input.setDraft({ text: '已再次改写', references: [] })
  c.input.submit()
  assert.equal(send.mock.callCount(), 0)
  c.pending.resolve({ ok: true })
  await c.wait(undefined)
  assert.equal(c.input.draftSnapshot.text, '已再次改写')
  assert.equal(send.mock.callCount(), 0)
  c.input.submit()
  assert.equal(send.mock.callCount(), 1)
  assert.equal(c.session.updateQueue.mock.callCount(), 1)
})

test('撤回途中刷新，恢复当前引用和文件，旧回执不替用户确认，发送后清理', async t => {
  const c = await setup(t, { files: async () => [attachment] })
  c.editor.begin('A', '原文')
  await c.request
  c.input.setDraft(changed)
  c.dispose()
  const next = await setup(t, { id: c.id })
  c.pending.resolve({ ok: true })
  assert.deepEqual(next.input.draftSnapshot, changed)
  const [draft] = next.drafts.values()
  assert.equal(draft.file.name, attachment.name)
  assert.equal(await draft.file.text(), '不可丢失')
  assert.equal(next.editor.getSnapshot().phase, 'unknown')
  assert.equal(next.session.updateQueue.mock.callCount(), 0)
  await next.editor.acknowledge()
  assert.equal((await next.saved()).confirmed, true)
  next.input.state.set({ phase: 'plain', draft: '', draftRev: 3, attachmentIds: [] })
  assert.equal(await next.saved(), undefined)
})

test('备份无法写入时不请求撤回，用户的修改仍在', async t => {
  const c = await setup(t)
  t.mock.method(localStorage, 'setItem', () => { throw new Error('quota') })
  c.editor.begin('A', '原文')
  c.input.setDraft(changed)
  await c.wait('backupFailed')
  assert.equal(c.session.updateQueue.mock.callCount(), 0)
  assert.deepEqual(c.input.draftSnapshot, changed)
})

test('原项已被领取或回执丢失时保留草稿，核对后才能发送', async t => {
  for (const missing of [true, false]) {
    const c = await setup(t)
    c.editor.begin('A', '原文')
    await c.request
    c.input.setDraft(changed)
    if (missing) c.pending.resolve({ ok: false, error: { code: 'session/queue-item-not-found' } })
    else c.pending.reject(new Error('offline'))
    await c.wait(missing ? 'changed' : 'unknown')
    assert.deepEqual(c.input.draftSnapshot, changed)
    await c.editor.acknowledge()
    assert.equal(c.input.submit.mock.callCount(), 0)
    assert.equal(c.session.updateQueue.mock.callCount(), 1)
  }
})

test('恢复遇到另一份草稿，明确追加后引用偏移与两份正文都保留', async t => {
  const c = await setup(t)
  c.editor.begin('A', '原文')
  await c.request
  c.input.setDraft(changed)
  c.pending.resolve({ ok: true })
  await c.wait(undefined)
  c.dispose()
  const draft = { text: '先前输入', references: [] }
  const next = await setup(t, { id: c.id, draft })
  assert.equal(next.editor.getSnapshot().phase, 'conflict')
  assert.deepEqual(next.input.draftSnapshot, draft)
  await next.editor.acknowledge()
  const merged = next.input.draftSnapshot
  assert.equal(merged.text, draft.text + '\n\n' + changed.text)
  assert.equal(merged.references[0].offset, merged.text.indexOf('@path'))
  assert.equal(next.editor.getSnapshot(), null)
})

test('附件读失败或备份期间原文已变化，都不删除队列中的消息', async t => {
  for (const failed of [true, false]) {
    const files = Promise.withResolvers()
    const c = await setup(t, { files: () => files.promise })
    c.editor.begin('A', '原文')
    c.input.setDraft(changed)
    if (failed) files.reject(new Error('download failed'))
    else {
      c.inbox.set({ 'next-turn': [{ ...original, content: [{ type: 'text', text: '其他客户端的修改' }] }] })
      files.resolve([])
    }
    await c.wait(failed ? 'backupFailed' : 'changed')
    assert.equal(c.session.updateQueue.mock.callCount(), 0)
    assert.deepEqual(c.input.draftSnapshot, changed)
  }
})

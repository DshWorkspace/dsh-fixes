// 入队后 DSH 只保留发给模型的字符串。按原生提交标识关联序列化前的引用和引文。
const key = sessionId => 'dsh.fixes.queued-references.' + sessionId

function saved(id) {
  try { return JSON.parse(localStorage.getItem(key(id))) ?? {} } catch { return {} }
}

export function queuedDraft(sessionId, row, text) {
  const record = saved(sessionId)[row.source?.rpcId]
  if (record?.text === text) return record.draft
}

/** 只在本次带引用的提交中观察 DSH 分配的 ID，不改变上传、回执和原附件的归属。 */
export function rememberReferences(ctx, enabled) {
  const service = ctx.conversation
  const original = Object.getOwnPropertyDescriptor(service, 'sendSession')
  const send = service.sendSession
  let live = true
  function sendSession(session, text, ...args) {
    if (!live || !enabled.getSnapshot()) return send.call(this, session, text, ...args)
    const id = session.sessionId
    const binding = ctx.sessions.binding(id)
    const draft = binding && service.input.for(binding.ctx).draftSnapshot
    if (!draft?.references.length && !draft?.quotes?.length) return send.call(this, session, text, ...args)
    const observed = new Proxy(session, {
      get(target, name) {
        if (name === 'beginSubmission') return options => {
          // 发送回执可早于队列推送，跟到 DSH 正式交接回显后才结束观察。
          const submission = target.beginSubmission({ ...options, onRetire(result) {
            remember()
            stop()
            options.onRetire?.(result)
          } })
          const inbox = target.projections.faceOf('inbox')
          const remember = () => {
            const rows = inbox.getSnapshot()?.['next-turn'] ?? []
            if (!rows.some(row => row.source?.rpcId === submission.requestId)) return
            const records = saved(id)
            records[submission.requestId] = { text, draft }
            try { localStorage.setItem(key(id), JSON.stringify(records)) } catch { /* 队列仍持有完整的已序列化文本。 */ }
            stop()
          }
          const stop = inbox.subscribe(remember)
          return submission
        }
        const value = target[name]
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    return send.call(this, observed, text, ...args)
  }
  Object.defineProperty(service, 'sendSession', { configurable: true, value: sendSession })
  return () => {
    live = false
    if (Object.getOwnPropertyDescriptor(service, 'sendSession')?.value !== sendSession) return
    if (original) Object.defineProperty(service, 'sendSession', original)
    else Reflect.deleteProperty(service, 'sendSession')
  }
}

export function forgetReferences(id, rows) {
  const records = saved(id)
  const expired = Object.keys(records).filter(rpcId => !rows.some(row => row.source?.rpcId === rpcId))
  if (!expired.length) return
  for (const rpcId of expired) delete records[rpcId]
  try {
    if (Object.keys(records).length) localStorage.setItem(key(id), JSON.stringify(records))
    else localStorage.removeItem(key(id))
  } catch { /* 不可写时保留原记录。 */ }
}

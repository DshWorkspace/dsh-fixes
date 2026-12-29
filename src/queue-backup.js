import { createStore, promisifyRequest } from 'idb-keyval'

// 正文逐键变化，图片和文件可能很大。原稿、附件与当前正文分开写，回执只改操作状态。
const store = createStore('dsh-fixes', 'queue-drafts')
const liveKey = token => 'dsh.fixes.queue-draft.' + token

export function saveWorkingDraft(token, draft) {
  localStorage.setItem(liveKey(token), JSON.stringify(draft))
}

export async function readBackup(key) {
  return store('readonly', async table => {
    const entry = await promisifyRequest(table.get(key))
    if (!entry) return
    const files = await promisifyRequest(table.get(entry.token))
    const draft = JSON.parse(localStorage.getItem(liveKey(entry.token))) ?? entry.draft
    return { ...entry, draft, files }
  })
}

/** 同一会话至多一份待交接的原稿。事务完成后才允许删除原队列项。 */
export function createBackup(key, entry, files) {
  return store('readwrite', table => {
    try {
      table.add(entry, key)
      table.add(files, entry.token)
      return promisifyRequest(table.transaction)
    } catch (error) {
      table.transaction.abort()
      throw error
    }
  })
}

/** 旧请求及旧标签页的迟到回执不能清理后来的一次撤回。 */
async function changeBackup(key, token, change) {
  await store('readwrite', async table => {
    const entry = await promisifyRequest(table.get(key))
    if (entry?.token !== token) throw new Error('Queue draft changed')
    change(table, entry)
    await promisifyRequest(table.transaction)
  })
}

/** 确认交接后释放原生输入副本，刷新时仍可恢复最新正文与草稿中的附件。 */
export function confirmBackup(key, token, draft) {
  return changeBackup(key, token, (table, entry) => {
    table.put({ token, id: entry.id, confirmed: true, draft }, key)
  })
}

export function saveWorkingFiles(key, token, files) {
  return changeBackup(key, token, table => table.put(files, token))
}

export async function clearBackup(key, token) {
  await changeBackup(key, token, table => {
    table.delete(key)
    table.delete(token)
  })
  localStorage.removeItem(liveKey(token))
}

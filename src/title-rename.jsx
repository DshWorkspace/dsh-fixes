import { IconEditOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import css from './title-rename.css'

/** 按点击位置所属的会话解析原生动作，分栏和归档会话也沿用各自的改名流程。 */
function openRename(menus, sessionId, displayTitle) {
  const menu = menus.resolve({ kind: 'session', value: { sessionId, displayTitle } })
  try {
    menu.select('session.rename/rename')
  } finally {
    menu.dispose()
  }
}

function TitleRename({ sessionId, useSessions, useAccess, useRenameEnabled, menus, t }) {
  const enabled = useRenameEnabled(value => value)
  const allowed = useAccess('session/rename')
  const displayTitle = useSessions(state => {
    const row = state.byId[sessionId]
    if (row && !row.blank && !row.removed && row.origin !== 'subagent') return row.displayTitle
  })
  if (!enabled || !allowed || !displayTitle) return null
  return <RenameControl key={sessionId} sessionId={sessionId} displayTitle={displayTitle} menus={menus} label={t('rename')} />
}

/** 普通标题没有独立插槽。沿用原生右键触发器和 Tab 顺序，只给最后一段的静态标题加编辑入口。 */
function RenameControl({ sessionId, displayTitle, menus, label }) {
  const marker = useRef(null)
  const [segment, setSegment] = useState(null)
  useLayoutEffect(() => {
    const header = marker.current.closest('[data-slot="conversation.session.header"]')
    const title = header.querySelector('nav > span:last-child > span:has(+ [data-slot="conversation.session.header.lineage"])')
    if (!title) return
    const crumb = title.parentElement
    const click = event => {
      if (event.target !== title && event.target !== crumb) return
      const selection = title.ownerDocument.getSelection()
      if (!selection.isCollapsed && selection.containsNode(title, true)) return
      openRename(menus, sessionId, displayTitle)
    }
    const keydown = event => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      if (event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      event.preventDefault()
      openRename(menus, sessionId, displayTitle)
    }
    crumb.dataset.dshRename = ''
    crumb.setAttribute('role', 'button')
    crumb.setAttribute('aria-label', label + ' · ' + displayTitle)
    crumb.setAttribute('aria-haspopup', 'dialog')
    crumb.addEventListener('click', click)
    crumb.addEventListener('keydown', keydown)
    setSegment(crumb)
    return () => {
      crumb.removeEventListener('click', click)
      crumb.removeEventListener('keydown', keydown)
      delete crumb.dataset.dshRename
      crumb.removeAttribute('role')
      crumb.removeAttribute('aria-label')
      crumb.removeAttribute('aria-haspopup')
    }
  }, [sessionId, displayTitle, menus, label])
  return <>
    <style ref={marker}>{css}</style>
    {segment && createPortal(<IconEditOutlineRegular size={14} aria-hidden="true" />, segment)}
  </>
}

export function installTitleRename(ctx, enabled) {
  const name = 'conversation.session.header.actions'
  ctx.slots.inject(name, () => ctx.slots.register({
    name, id: 'dsh-fixes', locale: 'dsh-fixes',
    inject: () => ({ hooks: { renameEnabled: enabled }, menus: ctx.contextMenus }),
  }, TitleRename))
}

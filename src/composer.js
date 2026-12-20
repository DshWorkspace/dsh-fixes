import { useLayoutEffect } from 'react'

/**
 * DSH 内置的 Lexical 没有单独导出节点类。使用当前编辑器注册的类，
 * 在原粘贴事务内转换文本，保留 DSH 已做的占位符清理、选区和撤销边界。
 */
function fixPaste(editor) {
  const Text = editor._nodes?.get('text')?.klass
  const LineBreak = editor._nodes?.get('linebreak')?.klass
  if (!Text || !LineBreak || !editor.registerNodeTransform) return

  return editor.registerNodeTransform(Text, node => {
    if (!editor._updateTags?.has('paste')) return
    const text = node.getTextContent()
    if (!text.includes('\n')) return

    // 将换行独立出来，避免预编辑占位字符落到文本节点的末尾换行之后。
    const cuts = []
    for (const match of text.matchAll(/\r?\n/g)) cuts.push(match.index, match.index + match[0].length)
    for (const part of node.splitText(...cuts)) {
      if (part.getTextContent().endsWith('\n')) part.replace(new LineBreak())
    }
  })
}

/**
 * Firefox 在软折行处有两个视觉光标位置。Lexical 重设光标后，第一次向后移动
 * 可能只切换了视觉行。只有原生删除停在原处时才继续向前找字符边界。
 */
function fixBackspace(editor) {
  const command = Array.from(editor._commands?.keys() ?? []).find(key => key.type === 'DELETE_CHARACTER_COMMAND')
  if (!command || !editor.registerCommand) return

  // Lexical 的 LOW 优先级在 DSH 的命令、引用处理之后，在普通文本默认处理之前。
  return editor.registerCommand(command, backward => {
    const selection = editor._pendingEditorState?._selection
    if (!backward || editor.isComposing() || selection?.anchor?.type !== 'text' || !selection.isCollapsed()) return false
    const { key, offset } = selection.anchor
    if (!offset || !selection.anchor.getNode().isSimpleText()) return false

    selection.deleteCharacter(true)
    if (!selection.isCollapsed() || selection.anchor.key !== key || selection.anchor.offset !== offset) return true

    // 直接接着浏览器的光标走。再次调用 Lexical 的 modify 会重设光标，回到同一折行处。
    const caret = editor.getRootElement().ownerDocument.getSelection()
    const node = caret.focusNode
    if (caret.focusOffset !== offset || !editor.getElementByKey(key)?.contains(node)) return true
    caret.modify('move', 'backward', 'character')
    if (caret.focusNode === node && caret.focusOffset < offset) {
      selection.focus.set(key, caret.focusOffset, 'text')
      selection.removeText()
    }
    return true
  }, 1)
}

/** 跟随原生输入框装卸，无需替换 InputBar，也不干预其他编辑器。 */
function ComposerFixes({ editor, firefox }) {
  useLayoutEffect(() => {
    if (!editor) return
    const removePaste = fixPaste(editor)
    const removeBackspace = firefox ? fixBackspace(editor) : undefined
    return () => {
      removeBackspace?.()
      removePaste?.()
    }
  }, [editor, firefox])
  return null
}

export function installComposerFixes(ctx, firefox) {
  const name = 'conversation.input.overlay'
  ctx.slots.inject(name, () => ctx.slots.register({
    name, id: 'dsh-fixes',
    inject: id => ({ editor: ctx.conversation.input.for(ctx.sessions.scope(id)).editor, firefox }),
  }, ComposerFixes))
}

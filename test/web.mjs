import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { chromium, firefox } from 'playwright-core'
import pkg from '../package.json' with { type: 'json' }

const root = dirname(import.meta.dirname)
const runtime = join(root, '.runtime')
const dsh = process.env.DSH_BIN || 'dsh'
const archive = join(root, 'artifacts', pkg.name + '-' + pkg.version + '.tgz')

/** 隔离的 Web Profile，两个工作区分别持有不同的编辑器实例。 */
async function seed(home) {
  const now = new Date().toISOString()
  const workspaces = {}
  for (const title of ['Test', 'Other']) {
    const path = join(home, title)
    await mkdir(path)
    await writeFile(join(path, 'menu-reference.txt'), '')
    workspaces[crypto.randomUUID()] = { title, path, sessionIds: [], createdAt: now, updatedAt: now }
  }
  const workspaceIds = Object.keys(workspaces)
  await mkdir(join(home, 'storages'))
  await writeFile(join(home, 'storages/workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds, defaultWorkspaceId: workspaceIds[0], pinnedSessionIds: [], archivedSessionIds: [] },
    tables: { workspaces },
  }))
}

async function settle(page) {
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
}

/** 读编辑器存储的正文，区分真实换行、预编辑占位字符和浏览器补的 br。 */
async function draft(input) {
  return input.evaluate(el => el.__lexicalEditor.getEditorState().toJSON().root.children.map(paragraph =>
    paragraph.children.map(node => node.type === 'linebreak' ? '\n' : node.text).join('')).join('\n'))
}

async function paste(input, text) {
  // Firefox 的合成 ClipboardEvent 会忽略构造参数里的 clipboardData。
  await input.evaluate((el, text) => {
    const data = new DataTransfer()
    data.setData('text/plain', text)
    const event = new ClipboardEvent('paste', { cancelable: true, bubbles: true })
    Object.defineProperty(event, 'clipboardData', { value: data })
    el.dispatchEvent(event)
  }, text)
  await settle(input.page())
}

async function checkPaste(page, input, engine) {
  const text = '第一行\n第二行\n第三行\n第四行'
  await input.click()
  await input.press('Control+a')
  await paste(input, text)
  assert.equal(await draft(input), text)
  const height = () => input.evaluate(el => el.offsetHeight)
  const base = await height()
  const line = await input.evaluate(el => parseFloat(getComputedStyle(el).lineHeight))
  await input.press('Control+a')
  await paste(input, text + '\n')
  assert.equal(await draft(input), text + '\n')
  const before = await height()
  if (engine === chromium) {
    const cdp = await page.context().newCDPSession(page)
    await input.press('Control+Home')
    await input.press('ArrowRight')
    await settle(page)
    const ime = text => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    for (const commit of [false, true]) {
      await ime('t')
      await settle(page)
      assert.equal(await height(), before, '首行预编辑不能撑高输入框')
      if (commit) await page.keyboard.insertText('他')
      else await ime('')
      await settle(page)
      assert.equal(await height(), before)
      assert.equal(await draft(input), (commit ? text.replace('第一', '第他一') : text) + '\n')
    }
  }
  assert.equal(before, base + line, '粘贴时就要显示用户保留的末尾空行')
  const previous = await draft(input)
  await input.press('Control+a')
  await paste(input, '头\t尾\r\n\r\n\uFFFC')
  assert.equal(await draft(input), '头\t尾\n\n')
  await input.press('Control+z')
  await settle(page)
  assert.equal(await draft(input), previous, '一次撤销恢复粘贴前的正文')
  await input.press('Control+Shift+z')
  await settle(page)
  assert.equal(await draft(input), '头\t尾\n\n')
  await page.keyboard.insertText('后')
  await settle(page)
  assert.equal(await draft(input), '头\t尾\n\n后')
}

async function checkBackspace(page, input) {
  await input.click()
  await input.press('Control+a')
  const text = 'abcdefghij'.repeat(24)
  await page.keyboard.insertText(text)
  await settle(page)
  // 用真实排版找到折行边界，不假定字体、行宽和每行字数。
  const point = await input.evaluate(el => {
    const rects = el.querySelector('[data-lexical-text]').getClientRects()
    if (rects.length < 2) throw new Error('没有自动折行')
    return [rects[0].right - 1, rects[0].top + rects[0].height / 2]
  })
  await page.mouse.click(...point)
  await settle(page)
  const offset = () => input.evaluate(el => el.ownerDocument.getSelection().focusOffset)
  const end = await offset()
  assert.ok(end > 2 && end < text.length)
  await input.press('Backspace')
  await settle(page)
  assert.equal(await draft(input), text.slice(0, end - 1) + text.slice(end), '自动折行处应只删除前一个字')
  assert.equal(await offset(), end - 1)
  await input.press('Backspace')
  await settle(page)
  assert.equal(await draft(input), text.slice(0, end - 2) + text.slice(end))
  assert.equal(await offset(), end - 2)
  await input.press('Control+a')
  await page.keyboard.insertText('abc')
  await input.press('Shift+Enter')
  await page.keyboard.insertText('def')
  await input.press('Control+Home')
  await input.press('End')
  await settle(page)
  await input.press('Backspace')
  await settle(page)
  assert.equal(await draft(input), 'ab\ndef')
  await input.press('Shift+ArrowLeft')
  await settle(page)
  await input.press('Backspace')
  await settle(page)
  assert.equal(await draft(input), 'a\ndef')
}

/** 空结果会在同一帧内自动关闭，单看输入后的最终状态捕捉不到闪现。 */
async function checkSlashMenu(page, input) {
  const menu = page.locator('[data-trigger-menu]')
  await input.click()
  await input.press('Control+a')
  await paste(input, '查看 /tmp/目录')
  await menu.waitFor({ state: 'detached' })
  const stop = await page.evaluateHandle(() => {
    let openings = 0
    const observer = new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node.nodeType === 1 && (node.matches('[data-trigger-menu]') || node.querySelector('[data-trigger-menu]'))) openings++
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => { observer.disconnect(); return openings }
  })
  await input.press('a')
  await input.press('b')
  await page.keyboard.insertText('，继续输入')
  await settle(page)
  const openings = await stop.evaluate(read => read())
  await stop.dispose()
  assert.equal(await draft(input), '查看 /tmp/目录ab，继续输入')
  assert.equal(openings, 0, '路径和正文没有匹配项时不应短暂挂载命令菜单')

  await input.press('Control+a')
  await paste(input, '/planx')
  await input.press('Backspace')
  await menu.getByRole('option').filter({ hasText: /plan/i }).first().waitFor()
  await input.press('Escape')
  await menu.waitFor({ state: 'detached' })
  assert.equal(await draft(input), '/plan')

  // 空格将命令转换成独立节点。删除分隔符后，原生处理应先选中命令，再删除。
  await input.press('Space')
  const command = input.locator('[data-composer-command="plan"]')
  await command.waitFor()
  assert.equal(await draft(input), '/plan ')
  await input.press('Backspace')
  await settle(page)
  assert.equal(await draft(input), '/plan')
  assert.equal(await command.getAttribute('data-selected'), null)
  await input.press('Backspace')
  await settle(page)
  assert.equal(await command.getAttribute('data-selected'), '')
  await input.press('Backspace')
  await settle(page)
  assert.equal(await draft(input), '')

  await paste(input, '@menu-ref')
  await menu.getByRole('option').filter({ hasText: 'menu-reference.txt' }).waitFor()
  await input.press('Escape')
}

/** 用同一模块的多个行 ID 验证标题、描述、配置入口和原生筛选。 */
async function checkComponents(page, enabled) {
  const entry = page.locator('[data-plugin-package="fixture-parts"]')
  if (!await entry.isVisible()) await page.getByRole('button', { name: 'Back to plugins' }).click()
  await entry.getByRole('button').click()
  const bundle = page.locator('[data-plugin-detail="fixture-parts"]')
  const rows = bundle.locator('[data-plugin-rows]')
  const source = bundle.locator('[data-plugin-source] code').first()
  const row = id => rows.locator(`[data-plugin-row$=":${id}"]`)
  const identifiers = id => row(id).locator('code:visible').allTextContents()
  const example = row('fixture-parts')
  const identifier = example.locator('code:visible').first()
  const configure = example.getByRole('button', { name: 'Configure Example' })
  const description = example.getByText('Component description', { exact: true })
  const font = locator => locator.evaluate(node => getComputedStyle(node).fontFamily)
  await configure.waitFor()
  await description.waitFor()
  assert.deepEqual(await identifiers('alias'), ['alias', 'fixture-parts'])
  assert.deepEqual(await identifiers('Example'), ['fixture-parts'])
  assert.deepEqual(await identifiers('fixture-parts'), enabled ? ['fixture-parts'] : ['fixture-parts', 'fixture-parts'])
  const textFont = await font(configure)
  const codeFont = await font(identifier)
  assert.notEqual(textFont, codeFont)
  assert.equal(await font(description), enabled ? textFont : codeFont)

  // 模拟 DSH 切换代码字体，检查已挂载的标识以及进入配置页后重新渲染的标识。
  const override = await page.addStyleTag({ content: 'body { --dsh-font-family-code: FixtureMono; }' })
  const customFont = await font(identifier)
  assert.equal(await font(source), customFont, '代码来源应与组件标识使用相同的字体')
  assert.equal(await font(bundle.locator('code[data-plugin-name]')), customFont)
  assert.equal(await font(description), enabled ? textFont : codeFont)
  if (!enabled) {
    assert.equal(customFont, codeFont)
    await override.evaluate(node => node.remove())
    return
  }
  assert.match(customFont, /^FixtureMono,/)
  assert.equal(await font(row('extra-1').getByText('Component description')), textFont)

  // 根节点、主题和局部组件都可以单独指定等宽字体，移除后恢复当前代码字体。
  const theme = await page.addStyleTag({ content: `
    :root { --dsw-font-mono: RootMono; }
    [data-plugin-source] { --dsw-font-mono: LocalMono; }
  ` })
  assert.equal(await font(identifier), 'RootMono')
  assert.equal(await font(source), 'LocalMono')
  await theme.evaluate(node => {
    node.textContent = 'body { --dsw-font-mono: ThemeMono; }'
    document.head.prepend(node)
  })
  assert.equal(await font(identifier), 'ThemeMono')
  await theme.evaluate(node => node.remove())
  assert.equal(await font(source), customFont)

  const filter = rows.getByRole('searchbox')
  await filter.fill('alias')
  await example.waitFor({ state: 'detached' })
  assert.deepEqual(await identifiers('alias'), ['alias', 'fixture-parts'])
  await filter.clear()
  await example.waitFor()
  assert.deepEqual(await identifiers('fixture-parts'), ['fixture-parts'])
  for (const id of ['fixture-parts', 'alias', 'Example']) {
    const expected = await identifiers(id)
    await row(id).getByRole('button', { name: 'Configure Example' }).click()
    const detail = page.locator(`[data-plugin-row-detail="fixture-parts#${id}"]`)
    await detail.getByText('Fixture settings').waitFor()
    assert.deepEqual(await detail.locator('code:visible').allTextContents(), expected)
    for (const code of await detail.locator('code:visible').all()) assert.equal(await font(code), customFont)
    assert.equal(await font(detail.getByText('Component description')), textFont)
    await detail.getByRole('button', { name: 'Back to Example' }).click()
    await example.waitFor()
    assert.deepEqual(await identifiers('fixture-parts'), ['fixture-parts'])
  }
  await override.evaluate(node => node.remove())
  assert.equal(await font(identifier), codeFont)
  assert.equal(await font(source), codeFont)
}

async function checkLifecycle(page, input) {
  // 另一页保持会话打开，验证旧包装被其他插件持有时，重载仍能原地继续编辑。
  const chat = await page.context().newPage()
  chat.setDefaultTimeout(8000)
  await chat.goto(page.url())
  const composer = chat.locator('[data-composer-input][contenteditable=true]:visible')
  await composer.waitFor()
  await chat.evaluate(() => window.wrapFixtureComposer())
  await chat.locator('button[aria-label="New session in Test"]').evaluate(button => button.click())
  await chat.locator('[data-fixture-bar]').waitFor({ state: 'attached' })
  await composer.press('Control+a')
  let text = 'draft'
  await chat.keyboard.insertText(text)
  const entry = page.locator('[data-plugin-package="dsh-fixes"]')
  const title = 'Unofficial Fixes & Improvements'
  const toggle = page.getByRole('switch', { name: 'Enable ' + title, exact: true })
  for (const enabled of [false, true]) {
    await page.getByRole('button', { name: 'Plugins', exact: true }).click()
    // 旧版在卡片上提供开关，新版要从列表进入详情。只切换整包，不操作组件开关。
    await entry.getByText(title, { exact: true }).waitFor()
    if (!await entry.getByRole('switch').count()) await entry.getByRole('button').click()
    await toggle.click()
    await toggle.and(page.locator(`[aria-checked="${enabled}"]:enabled`)).waitFor()
    await checkComponents(page, enabled)
    await chat.waitForFunction(on => !!getComputedStyle(document.body).getPropertyValue('--dsw-font-mono').trim() === on, enabled)
    assert.equal(await draft(composer), text)
    await composer.press('End')
    await composer.press('x')
    await settle(chat)
    text += 'x'
    assert.equal(await chat.locator('[data-slot-error="conversation.composer.bar"]').count(), 0, '重载时输入栏崩溃')
    assert.equal(await draft(composer), text)
    assert.equal(await chat.locator('[data-fixture-bar]').count(), 1, '不应覆盖后加载的输入栏组件')
    await page.locator('button[aria-label="New session in Test"]').evaluate(button => button.click())
    await input.click()
    // 离开插件管理页后，其他界面的等宽字体仍随插件启停。
    const [mono, code] = await input.evaluate(el => {
      const style = getComputedStyle(el)
      return ['--dsw-font-mono', '--ds-font-family-code'].map(name => style.getPropertyValue(name).trim())
    })
    assert.ok(code)
    assert.equal(mono, enabled ? code : '')
    await input.press('Control+a')
    await paste(input, 'first\nsecond\n')
    assert.equal(await draft(input), 'first\nsecond\n')
    assert.equal(await input.locator('br:not([data-lexical-managed-linebreak])').count(), enabled ? 2 : 0)
    // 停用插件后，Chromium 可能把光标放在粘贴的末尾换行之前。用空草稿验证两个入口。
    await input.press('Control+a')
    await input.press('Backspace')
    await settle(page)
    assert.equal(await draft(input), '')
    const command = page.locator('[data-trigger-menu] [id^="dsh-slash-option-command-"]').first()
    await page.getByRole('button', { name: 'Add files or run commands' }).click()
    await command.waitFor()
    await input.press('Escape')
    await command.waitFor({ state: 'detached' })
    await input.press('/')
    await command.waitFor()
    await input.press('Escape')
    if (enabled) await checkSlashMenu(page, input)
  }
  await chat.close()
}

/** 本地模拟模型暂不回复，让 DSH 保持真实的生成状态。 */
async function checkShimmer(page, input, engine) {
  await input.press('Control+a')
  await page.keyboard.insertText('fixture')
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  // 详细视图中还会保留隐藏的工具行，只测实际显示的扫光。
  const sweep = page.locator('[data-shimmer=true] > [aria-hidden=true][inert] > span:visible').first()
  await sweep.waitFor()
  if (engine === firefox) {
    const position = await sweep.evaluate(node => getComputedStyle(node).maskPosition)
    await page.waitForFunction(([node, initial]) => getComputedStyle(node).maskPosition !== initial, [await sweep.elementHandle(), position])
    assert.deepEqual(await sweep.evaluate(node => [node, node.firstElementChild].map(el => getComputedStyle(el).transform)), ['none', 'none'])
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await sweep.waitFor({ state: 'hidden' })
  } else {
    assert.notEqual(await sweep.evaluate(node => getComputedStyle(node).transform), 'none')
  }
}

/** 原项撤回后输入框回到普通草稿，重新发送排到队尾。 */
async function checkQueue(page, input) {
  const dock = page.locator('[data-queue-dock]')
  const button = name => dock.getByRole('button', { name, exact: true })
  const edit = button('Edit queued message')
  const cancel = button('Cancel editing')
  const inline = dock.locator('textarea')
  await input.click()
  await paste(input, 'first queued')
  await input.press('Enter')
  await edit.and(page.locator(':enabled')).waitFor()
  await input.click()
  await paste(input, 'second queued')
  await input.press('Enter')
  await dock.getByRole('button', { name: '2 queued messages' }).click()
  await edit.first().click()
  assert.equal(await draft(input), 'first queued')
  assert.equal(await inline.count(), 0)
  await input.press('Shift+Enter')
  await page.keyboard.insertText('changed')
  await dock.getByText('first queued').waitFor({ state: 'detached' })
  await dock.getByText('second queued').waitFor()
  const queue = page.getByRole('button', { name: 'Queue message', exact: true })
  await queue.waitFor()
  assert.equal(await draft(input), 'first queued\nchanged')
  const current = await input.evaluate(el => el.closest('[data-conversation-session]').dataset.conversationSession)
  await page.locator('button[aria-label="New session in Other"]').evaluate(button => button.click())
  await page.waitForFunction(id => document.querySelector('[data-conversation-session]')?.dataset.conversationSession !== id, current)
  assert.equal(await dock.count(), 0)
  await page.locator(`[data-row-key="session:${current}"]`).click()
  await queue.waitFor()
  assert.equal(await draft(input), 'first queued\nchanged')
  await queue.click()
  await dock.getByRole('button', { name: '2 queued messages' }).waitFor()
  if (!await edit.count()) await dock.getByRole('button', { name: '2 queued messages' }).click()
  await edit.last().and(page.locator(':enabled')).waitFor()
  await dock.getByText(/changed/).waitFor()
  assert.equal(await edit.count(), 2)
  assert.match(await dock.locator('li').first().innerText(), /second queued/)
  await button('Remove queued message').first().click()
  await dock.getByText('second queued').waitFor({ state: 'detached' })
  await input.click()
  await page.keyboard.insertText('another draft')
  await edit.click()
  await inline.waitFor()
  assert.equal(await inline.inputValue(), 'first queued\nchanged')
  await cancel.click()
  assert.equal(await draft(input), 'another draft')
  await input.press('Control+a')
  await input.press('Backspace')
  // 附件草稿即使没有文字也占用主输入框。
  await page.locator('[data-composer-card] input[type=file]').setInputFiles({
    name: 'draft.txt', mimeType: 'text/plain', buffer: Buffer.from('keep'),
  })
  const file = page.getByRole('button', { name: 'Remove file draft.txt' })
  await file.waitFor()
  await edit.click()
  await inline.waitFor()
  await cancel.click()
  await file.click()
  await file.waitFor({ state: 'detached' })
  await edit.click()
  await dock.waitFor({ state: 'detached' })
  await queue.waitFor()
  await input.press('Control+a')
  await paste(input, 'check @menu-ref')
  await page.locator('[data-trigger-menu]').getByRole('option').filter({ hasText: 'menu-reference.txt' }).first().click()
  const reference = input.locator('[data-composer-chip="reference"]')
  await reference.waitFor()
  await queue.click()
  await edit.click()
  await dock.waitFor({ state: 'detached' })
  await queue.waitFor()
  await reference.waitFor()
  await page.reload()
  await reference.waitFor()
  await input.press('Control+a')
  await page.keyboard.insertText('queued with file')
  await page.locator('[data-composer-card] input[type=file]').setInputFiles({
    name: 'queued.txt', mimeType: 'text/plain', buffer: Buffer.from('keep'),
  })
  await page.getByRole('button', { name: 'Queue message', exact: true }).click()
  await dock.getByText('queued.txt', { exact: true }).waitFor()
  await button('Remove queued message').and(page.locator(':enabled')).waitFor()
  assert.equal(await edit.isDisabled(), true)
  await button('Remove queued message').click()
  await dock.waitFor({ state: 'detached' })
}

/** 标题、笔形图标和键盘共用原生弹窗。拖选和右键继续留给浏览器与 DSH。 */
async function checkRename(page) {
  const title = page.locator('header [data-dsh-rename][role=button]')
  const field = page.getByRole('dialog', { name: 'Rename session' }).getByRole('textbox')
  const original = await title.innerText()
  const label = title.getByText(original, { exact: true })
  const icon = title.locator('svg')
  const showsPen = () => icon.evaluate(el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
  const layout = await title.boundingBox()
  assert.equal(await showsPen(), false)
  await label.hover()
  await settle(page)
  assert.deepEqual(await title.boundingBox(), layout)
  assert.equal(await showsPen(), true)
  assert.match(await label.evaluate(el => getComputedStyle(el).textDecorationLine), /underline/)
  const pen = await icon.boundingBox()
  assert.ok(pen?.width && pen.height)
  await page.mouse.click(pen.x + pen.width / 2, pen.y + pen.height / 2)
  await field.and(page.locator(':focus')).waitFor()
  assert.equal(await field.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), original)
  // Firefox 的 fill 会触发组字事件，原生弹窗会把紧接着的 Escape 留给输入法。
  await field.pressSequentially('discard')
  await field.press('Escape')
  await field.waitFor({ state: 'hidden' })
  await label.click()
  assert.equal(await field.inputValue(), original)
  const renamed = 'Renamed session with a long title that will be truncated'
  await field.fill(renamed)
  await field.press('Enter')
  await field.waitFor({ state: 'hidden' })
  const text = title.getByText(renamed, { exact: true })
  await text.waitFor()
  assert.ok(await text.evaluate(el => el.scrollWidth > el.clientWidth))
  const { x, y, height } = await text.boundingBox()
  await page.mouse.move(x + 10, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + 70, y + height / 2, { steps: 5 })
  await page.mouse.up()
  await settle(page)
  assert.ok(await page.evaluate(() => getSelection().toString().length))
  assert.equal(await field.isVisible(), false)
  await text.click({ button: 'right' })
  const item = page.getByRole('menuitem', { name: /^Rename/ })
  await item.waitFor()
  await page.keyboard.press('Escape')
  await item.waitFor({ state: 'hidden' })
  await title.press('Enter')
  assert.equal(await field.inputValue(), renamed)
  await field.press('Escape')
  await field.waitFor({ state: 'hidden' })
}

async function checkSettings(page, input, url) {
  const setting = page.getByRole('switch', { name: 'Edit queued messages in the main input' })
  const rename = page.getByRole('switch', { name: 'Rename sessions by clicking the header title' })
  async function open() {
    await page.getByRole('button', { name: 'Plugins', exact: true }).click()
    await page.locator('[data-plugin-package="dsh-fixes"] button').first().click()
    await setting.waitFor()
  }
  await open()
  // 第二个浏览器不共用站点数据，修改要从 Profile 同步到已打开的详情页。
  const other = await page.context().browser().newPage({ locale: 'en-US' })
  await other.addInitScript(() => localStorage.setItem('dsh.fixes.rename-in-header', 'false'))
  await other.route('**/*', route => new URL(route.request().url()).origin === new URL(page.url()).origin ? route.continue() : route.abort())
  await other.goto(url)
  await other.getByRole('button', { name: 'Plugins', exact: true }).click()
  await other.locator('[data-plugin-package="dsh-fixes"] button').first().click()
  const mirrored = other.getByRole('switch', { name: 'Rename sessions by clicking the header title' })
  await mirrored.and(other.locator('[aria-checked="true"]')).waitFor()
  assert.equal(await rename.getAttribute('aria-checked'), 'true')
  await rename.click()
  await rename.and(page.locator('[aria-checked="false"]')).waitFor()
  await mirrored.and(other.locator('[aria-checked="false"]')).waitFor()
  await other.close()
  assert.equal(await setting.getAttribute('aria-checked'), 'true')
  await setting.click()
  await setting.and(page.locator('[aria-checked="false"]')).waitFor()
  await page.reload()
  await input.waitFor()
  await open()
  assert.equal(await setting.getAttribute('aria-checked'), 'false')
  assert.equal(await rename.getAttribute('aria-checked'), 'false')
  await page.locator('button[aria-label="New session in Test"]').evaluate(button => button.click())
  await input.click()
  await page.keyboard.insertText('another fixture')
  await input.press('Enter')
  await page.getByRole('button', { name: 'Stop generating' }).waitFor()
  await page.locator('header nav > span:last-child > span').first().click()
  await settle(page)
  assert.equal(await page.locator('header [data-dsh-rename]').count(), 0)
  assert.equal(await page.getByRole('dialog', { name: 'Rename session' }).count(), 0)
  await input.click()
  await page.keyboard.insertText('edit inline')
  await input.press('Enter')
  const dock = page.locator('[data-queue-dock]')
  await dock.getByRole('button', { name: 'Edit queued message' }).click()
  assert.equal(await dock.locator('textarea').inputValue(), 'edit inline')
  assert.equal(await draft(input), '')
  await dock.getByRole('button', { name: 'Cancel editing' }).click()
  await dock.getByRole('button', { name: 'Remove queued message' }).click()
  await page.getByRole('button', { name: 'Stop generating' }).click()
  // 两个浏览器引擎复用同一 Profile，离开前恢复开关。
  await open()
  for (const item of [rename, setting]) {
    await item.click()
    await item.and(page.locator('[aria-checked="true"]')).waitFor()
  }
}

async function check(engine, url, env) {
  const browser = await engine.launch({ executablePath: engine === firefox ? process.env.FIREFOX_BIN : process.env.CHROMIUM_BIN, env })
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'en-US', reducedMotion: 'no-preference' })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const localOnly = route => new URL(route.request().url()).origin === new URL(url).origin ? route.continue() : route.abort()
    await context.route('**/*', localOnly)
    await page.goto(url)
    if (engine === firefox) await page.getByRole('button', { name: 'Continue', exact: true }).click()
    const input = page.locator('[data-composer-input][contenteditable=true]:visible')
    await input.waitFor()
    await checkSlashMenu(page, input)
    await checkPaste(page, input, engine)
    const session = await input.evaluate(el => el.closest('[data-conversation-session]').dataset.conversationSession)
    await page.locator('button[aria-label="New session in Other"]').evaluate(button => button.click())
    await page.waitForFunction(id => document.querySelector('[data-conversation-session]')?.dataset.conversationSession !== id, session)
    await checkBackspace(page, input)
    await checkLifecycle(page, input)
    await checkShimmer(page, input, engine)
    await checkQueue(page, input)
    await page.getByRole('button', { name: 'Stop generating', exact: true }).click()
    await checkRename(page)
    await checkSettings(page, input, url)
    if (engine === chromium) {
      const zh = await browser.newPage({ locale: 'zh-CN' })
      zh.setDefaultTimeout(8000)
      await zh.route('**/*', localOnly)
      await zh.goto(url)
      await zh.getByRole('button', { name: '插件', exact: true }).click()
      await zh.locator('[data-plugin-package="dsh-fixes"]').getByText('非官方修复与体验改进', { exact: true }).waitFor()
      await zh.close()
    }
    assert.deepEqual(errors, [])
    console.log('通过 DSH Web 验收', engine.name(), browser.version())
  } finally {
    await browser.close()
  }
}

await mkdir(runtime, { recursive: true })
process.env.TMPDIR = runtime
const home = await mkdtemp(join(runtime, 'web-'))
const model = createServer(request => request.resume())
model.listen(0, '127.0.0.1')
await once(model, 'listening')
const env = {
  ...process.env, HOME: home, DSH_HOME: home, XDG_CACHE_HOME: join(home, 'cache'), XDG_DATA_HOME: join(home, 'data'),
  DEEPSEEK_API_KEY: 'fixture', DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + model.address().port, CI: '1',
  npm_config_cache: join(runtime, 'npm-cache'), pnpm_config_store_dir: join(runtime, 'pnpm-store'),
}
let server, exited
try {
  await seed(home)
  const fixture = 'file:' + join(import.meta.dirname, 'components')
  await promisify(execFile)(dsh, ['plugin', '--profile', 'web', 'add', archive, fixture, '--ignore-scripts'],
    { env, cwd: home, timeout: 120000 })
  server = spawn(dsh, ['web', '--no-open', '--host', '127.0.0.1', '--port', '0'], { env, cwd: home, stdio: ['ignore', 'pipe', 'inherit'] })
  exited = once(server, 'close')
  const lines = createInterface({ input: server.stdout, signal: AbortSignal.timeout(30000) })
  let url
  for await (const line of lines) {
    if (line.startsWith('dsh web: ')) { url = line.slice('dsh web: '.length); break }
  }
  assert.ok(url, 'DSH Web 未启动')
  // 首次使用确认由同一 Profile 共享，依次运行以免两页互相关闭对话框。
  await check(firefox, url, env)
  await check(chromium, url, env)
} finally {
  if (server?.exitCode === null) server.kill()
  await exited
  model.closeAllConnections()
  model.close()
  await rm(home, { recursive: true, force: true })
}

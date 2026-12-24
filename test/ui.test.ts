import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { chromium, type Browser, type Page } from 'playwright-core'
import { startApp, type App } from './app'

// The built app in the Chrome that is installed here. Needs `npm run build` first.

const MAC = process.platform === 'darwin'
const MOD = MAC ? 'Meta' : 'Control'
let app: App
let browser: Browser
let page: Page
const errors: string[] = []

before(async () => {
  app = await startApp({ 'Notes.md': '# Notes\n\nThe cat sat on the mat. Alpha beta.\n', 'sub/Other.md': 'Other text\n' })
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({ viewport: { width: 1300, height: 850 } })
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto(app.url)
  await page.getByText('Notes', { exact: true }).click()
  await page.getByText('The cat sat').waitFor()
})
after(async () => {
  if (process.env.SHOTS) {
    fs.mkdirSync(process.env.SHOTS, { recursive: true })
    await page?.screenshot({ path: path.join(process.env.SHOTS, `${process.platform}.png`) })
  }
  await browser?.close()
  await app?.stop()
})

const onDisk = async (rel: string, ok: (s: string) => boolean) => {
  let text = ''
  for (let i = 0; i < 100; i++) {
    text = fs.readFileSync(path.join(app.folder, rel), 'utf8')
    if (ok(text)) return
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.fail(`On disk: ${text}`)
}
const ask = async (text: string) => {
  await page.locator('.chat textarea, textarea').last().fill(text)
  await page.keyboard.press('Enter')
}

test('writes what is typed', async () => {
  assert.equal(await page.title(), '2ndraft')
  await page.getByText('The cat sat').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Typed here.')
  await onDisk('Notes.md', (s) => s.includes('Typed here.'))
})

test('shortcuts work and are named for this system', async () => {
  await page.locator('.ws-button').click()
  const other = await page.locator('.ws-menu kbd').textContent()
  await page.locator('.ws-button').click()
  assert.equal(other, MAC ? '⇧⌘O' : 'Ctrl+Shift+O')
  await page.keyboard.press(`${MOD}+f`)
  await page.locator('.find-bar').waitFor()
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${MOD}+o`)
  await page.keyboard.type('other')
  await page.locator('.qo-name', { hasText: 'Other' }).waitFor()
  await page.keyboard.press('Enter')
  await page.getByText('Other text').waitFor()
  await page.keyboard.press(`${MAC ? 'Control' : 'Alt'}+1`)
  await page.locator('.editor-pane:not(.behind)').getByText('The cat sat').waitFor()
})

test('the shortcuts on the list do what it says', async () => {
  const pane = page.locator('.editor-pane:not(.behind)')
  await page.keyboard.press(`${MOD}+/`)
  await page.locator('.shortcuts').getByText('Strikethrough').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.shortcuts').waitFor({ state: 'detached' })
  await pane.getByText('The cat sat').click()
  await page.keyboard.press(`${MOD}+Shift+e`)
  await pane.locator('.mode-pick.suggest').waitFor()
  await page.keyboard.press(`${MOD}+Shift+e`)
  await pane.locator('.mode-pick.direct').waitFor()
  await page.keyboard.press(`${MOD}+k`)
  await pane.locator('.bubble-link input').waitFor()
  await page.keyboard.press('Escape')
  await pane.locator('.prose:focus').waitFor()
  await page.keyboard.press(`${MOD}+Shift+k`)
  await pane.locator('.ask-pop').waitFor()
  await page.keyboard.press('Escape')
  await pane.locator('.ask-pop').waitFor({ state: 'detached' })
})

test('a shortcut can be changed, and changed back', async () => {
  const pane = page.locator('.editor-pane:not(.behind)')
  const dialog = page.locator('.shortcuts')
  const change = async (name: string, press: string) => {
    await page.keyboard.press(`${MOD}+/`)
    await dialog.getByRole('button', { name: new RegExp(`^${name}:`) }).click()
    await page.keyboard.press(press)
    await dialog.locator('.key.on').waitFor({ state: 'detached' })
  }
  const close = async () => {
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await pane.getByText('The cat sat').click()
  }
  const suggesting = pane.locator('.mode-pick.suggest')
  await change('Suggesting on, off', `${MOD}+Alt+y`)
  await close()
  await page.keyboard.press(`${MOD}+Shift+e`)
  await page.waitForTimeout(150)
  assert.equal(await suggesting.count(), 0)
  await page.keyboard.press(`${MOD}+Alt+y`)
  await suggesting.waitFor()
  await page.keyboard.press(`${MOD}+Alt+y`)
  await suggesting.waitFor({ state: 'detached' })
  // Keys that are taken move over, also from one that is two presses.
  await change('Next comment', `${MOD}+j`)
  await dialog.getByText('“Go to chat” no longer has a shortcut.').waitFor()
  await dialog.getByRole('button', { name: /^Find:/ }).click()
  await page.keyboard.press(`${MOD}+c`)
  await dialog.getByText('is for copy and paste').waitFor()
  await page.keyboard.press('Escape')
  await page.reload()
  await page.locator('.editor-pane:not(.behind)').getByText('The cat sat').waitFor()
  await page.keyboard.press(`${MOD}+/`)
  await dialog.getByRole('button', { name: /^Go to chat: no shortcut/ }).waitFor()
  await dialog.getByRole('button', { name: 'Reset all' }).click()
  await dialog.getByRole('button', { name: 'Reset all' }).waitFor({ state: 'detached' })
  await close()
  await page.keyboard.press(`${MOD}+Shift+e`)
  await suggesting.waitFor()
  await page.keyboard.press(`${MOD}+Shift+e`)
  await suggesting.waitFor({ state: 'detached' })
})

test('quick prompts are made, changed and moved in the settings', async () => {
  const pane = page.locator('.editor-pane:not(.behind)')
  const settings = page.getByRole('dialog', { name: 'Settings' })
  const selected = settings.getByRole('region', { name: 'Selected text' })
  const row = (name: string) => selected.getByRole('listitem', { name, exact: true })
  const close = async () => {
    await page.keyboard.press('Escape')
    await settings.waitFor({ state: 'detached' })
  }
  const askBox = async () => {
    await pane.getByText('The cat sat').dblclick()
    await pane.getByRole('button', { name: /^Ask / }).click()
  }
  await askBox()
  await pane.getByRole('button', { name: 'Add a quick prompt' }).click()
  await page.keyboard.type('House style')
  await row('House style').getByLabel('Instructions').fill('Short words.\nNo adverbs.')
  await settings.getByRole('button', { name: /^House style: no shortcut/ }).click()
  await page.keyboard.press(`${MOD}+Alt+y`)
  await settings.getByRole('button', { name: /^House style: .*Y/ }).waitFor()
  await close()
  // The ask box is still there, with the new button in it.
  await pane.getByRole('button', { name: 'House style' }).click()
  await page.getByText('Heard: Short words.').waitFor()
  // What is sent is what is shown: the instructions, not the name.
  assert.match(await page.locator('.msg.user').last().innerText(), /Short words\.\s+No adverbs\./)
  // Its keys do the same, without the box.
  const asked = await page.locator('.msg.user').count()
  await pane.getByText('The cat sat').dblclick()
  await page.keyboard.press(`${MOD}+Alt+y`)
  await page.locator('.msg.user').nth(asked).waitFor()
  await page.getByText('Heard: Short words.').nth(1).waitFor()
  // A built-in one can be changed as well.
  await askBox()
  await pane.getByRole('button', { name: 'Shorten' }).click({ button: 'right' })
  assert.match(await row('Shorten').getByLabel('Instructions').inputValue(), /tighter/)
  await row('Shorten').getByLabel('Instructions').fill('Half as long.')
  // Deleting asks first, unless there is nothing in it to lose.
  const remove = (name: string) => selected.getByRole('button', { name: `Delete ${name}`, exact: true }).click()
  const question = page.getByRole('alertdialog', { name: 'Delete “House style”?' })
  await remove('House style')
  await question.waitFor()
  // Esc is for the question only, not for the settings behind it. Nor do shortcuts reach them.
  await page.keyboard.press(`${MOD}+Comma`)
  await page.keyboard.press('Escape')
  await question.waitFor({ state: 'detached' })
  assert.equal(await row('House style').count(), 1)
  await remove('House style')
  await question.getByRole('button', { name: 'Cancel' }).click()
  assert.equal(await row('House style').count(), 1)
  // Enter presses the button the cursor is on.
  await remove('House style')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  assert.equal(await row('House style').count(), 1)
  await selected.getByRole('button', { name: 'Add prompt' }).click()
  await remove('New prompt')
  await row('New prompt').waitFor({ state: 'detached' })
  await remove('House style')
  await question.getByRole('button', { name: 'Delete' }).click()
  await row('House style').waitFor({ state: 'detached' })
  await close()
  assert.equal(await pane.getByRole('button', { name: 'House style' }).count(), 0)
  await pane.getByRole('button', { name: 'Shorten' }).click()
  await page.getByText('Heard: Half as long.').waitFor()
  // The gear in the left panel opens them too.
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await settings.getByRole('button', { name: /^Move Fact check/ }).dragTo(row('Unslop'), { targetPosition: { x: 60, y: 4 } })
  assert.equal(await selected.getByLabel('Name', { exact: true }).first().inputValue(), 'Fact check')
  await settings.getByRole('button', { name: /^Move Shorten/ }).press('ArrowUp')
  await close()
  // One that was added and left empty is not kept.
  await askBox()
  await pane.getByRole('button', { name: 'Add a quick prompt' }).click()
  await close()
  assert.deepEqual(await pane.locator('.ask-chips button').allInnerTexts(), ['Fact check', 'Shorten', 'Unslop', ''])
  // The box has the cursor back a frame after the settings are gone.
  await pane.locator('.ask-row input:focus').waitFor()
  await page.keyboard.press('Escape')
  // The document takes the cursor back a frame later. What is typed before that would land in it.
  await pane.locator('.prose:focus').waitFor()
})

test('prompts for the whole document are behind the lightning bolt, a slash and their keys', async () => {
  const chat = page.locator('.chat')
  const box = chat.locator('textarea')
  const list = chat.getByRole('listbox', { name: 'Quick prompts' })
  const settings = page.getByRole('dialog', { name: 'Settings' })
  // The instructions are the message, for all to see.
  const told = async (text: string) => {
    await page.getByText(`Heard: ${text}`).last().waitFor()
    await page.locator('.msg.user').last().getByText(text).waitFor()
  }
  assert.equal(await box.getAttribute('placeholder'), null)
  // The menu leaves what is being typed alone.
  await box.fill('half a thought')
  await chat.getByRole('button', { name: 'Quick prompts' }).click()
  await list.getByRole('option', { name: 'Give feedback' }).click()
  await told('Give me honest feedback')
  assert.equal(await box.inputValue(), 'half a thought')
  // Found by name after a slash, which is not sent.
  await box.fill('')
  await box.pressSequentially('/re')
  assert.deepEqual(await list.getByRole('option').allInnerTexts(), ['Review'])
  await page.keyboard.press('Enter')
  await told('Made some rough changes')
  assert.equal(await box.inputValue(), '')
  // A slash that is no prompt is a message like any other.
  await box.pressSequentially('/nothing')
  await list.waitFor({ state: 'detached' })
  await page.keyboard.press('Enter')
  await page.getByText('Heard: /nothing').waitFor()
  // From the end of the menu to the settings, where they are a list of their own.
  await chat.getByRole('button', { name: 'Quick prompts' }).click()
  await list.getByRole('option', { name: 'Customize prompts' }).click()
  const whole = settings.getByRole('region', { name: 'Chat', exact: true })
  assert.equal(await whole.getByRole('listitem').count(), 2)
  await whole.getByRole('listitem', { name: 'Give feedback' }).getByLabel('Instructions').fill('Start with the pigeon.')
  await whole.getByRole('button', { name: /^Give feedback: no shortcut/ }).click()
  await page.keyboard.press(`${MOD}+Alt+j`)
  await whole.getByRole('button', { name: /^Give feedback: .*J/ }).waitFor()
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'detached' })
  await page.keyboard.press(`${MOD}+Alt+j`)
  await told('Start with the pigeon.')
})

test('the text style can be a heading of four levels', async () => {
  const pane = page.locator('.editor-pane:not(.behind)')
  await pane.getByText('The cat sat').click()
  await page.getByRole('button', { name: 'Text style' }).click()
  await page.getByRole('option', { name: 'Heading 4' }).click()
  await pane.locator('h4', { hasText: 'The cat sat' }).waitFor()
  assert.equal(await pane.locator('.block-select .pill-value').innerText(), 'Heading 4')
  await page.getByRole('button', { name: 'Text style' }).click()
  await page.getByRole('option', { name: 'Body' }).click()
  await pane.locator('p', { hasText: 'The cat sat' }).waitFor()
})

test('tools that do not fit wait behind an arrow', async () => {
  const bar = page.locator('.editor-pane:not(.behind)').getByRole('toolbar', { name: 'Formatting' })
  const arrow = bar.getByRole('button', { name: 'More tools' })
  const size = page.viewportSize()!
  await page.setViewportSize({ width: 2000, height: size.height })
  await arrow.waitFor({ state: 'detached' })
  await bar.getByRole('button', { name: /^Comment/ }).waitFor()
  await page.setViewportSize({ width: 1000, height: size.height })
  await arrow.waitFor()
  assert.equal(await bar.getByRole('button', { name: /^Footnote/ }).count(), 0)
  await arrow.click()
  for (const name of [/^Footnote/, /^Comment/]) await bar.getByRole('button', { name }).waitFor()
  // Each tool is there once, in the row or behind the arrow.
  for (const name of [/^Undo/, /^Bold/, /^Quote/, /^Table/]) assert.equal(await bar.getByRole('button', { name }).count(), 1, String(name))
  await page.keyboard.press('Escape')
  await bar.locator('.tool-pop').waitFor({ state: 'detached' })
  await page.setViewportSize(size)
})

test('the toolbar stays put when the cursor goes from a heading to the text', async () => {
  const pane = page.locator('.editor-pane:not(.behind)')
  const bold = pane.locator('.toolbar').getByRole('button', { name: /^Bold/ })
  const style = pane.locator('.toolbar').getByRole('button', { name: 'Text style', exact: true })
  const at: Record<string, number> = {}
  const note = async () => (at[(await style.innerText()).trim()] = (await bold.boundingBox())!.x)
  await pane.locator('.prose p').first().click()
  await page.waitForTimeout(100)
  await note()
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowUp')
  await page.waitForTimeout(100)
  await note()
  assert.deepEqual(Object.keys(at).sort(), ['Body', 'Heading 1'])
  assert.equal(at.Body, at['Heading 1'])
})

test('the theme, font and size are picked in the settings and kept', async () => {
  const family = () => page.locator('.editor-pane:not(.behind) .prose').evaluate((el) => getComputedStyle(el).fontFamily)
  assert.match(await family(), /^Calibri, Carlito/)
  const settings = page.getByRole('dialog', { name: 'Settings' })
  const open = async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await settings.getByRole('tab', { name: 'Appearance' }).click()
  }
  // They change nothing in the file, so they are not among the tools that do.
  for (const name of ['Font', 'Text size']) assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0)
  await open()
  await settings.getByRole('button', { name: 'Font', exact: true }).click()
  await page.getByRole('option', { name: 'Georgia' }).click()
  assert.match(await family(), /^Georgia/)
  // The size: by a step, from the list, with the keys; it stays when the font changes, and is kept.
  const size = () => page.locator('.editor-pane:not(.behind) .prose').evaluate((el) => getComputedStyle(el).fontSize)
  assert.equal(await size(), '17px')
  await settings.getByRole('button', { name: 'Larger text' }).click()
  assert.equal(await size(), '18px')
  await settings.getByRole('button', { name: 'Text size', exact: true }).click()
  await page.getByRole('option', { name: '24', exact: true }).click()
  assert.equal(await size(), '24px')
  await page.keyboard.press(`${MOD}+Shift+Comma`)
  assert.equal(await size(), '23px')
  await settings.getByRole('button', { name: 'Font', exact: true }).click()
  await page.getByRole('option', { name: 'Arial' }).click()
  assert.equal(await size(), '23px')
  await settings.getByRole('button', { name: 'Font', exact: true }).click()
  await page.getByRole('option', { name: 'Georgia' }).click()
  // The theme: both ways, and the one that was not there at first is kept.
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme)
  const was = await theme()
  const [first, other] = was === 'dark' ? ['Dark', 'Light'] : ['Light', 'Dark']
  const pick = (name: string) => settings.getByRole('button', { name, exact: true })
  assert.equal(await pick(first).getAttribute('aria-pressed'), 'true')
  await pick(other).click()
  assert.equal(await theme(), other.toLowerCase())
  assert.equal(await pick(first).getAttribute('aria-pressed'), 'false')
  await page.reload()
  await page.locator('.editor-pane:not(.behind)').getByText('The cat sat').waitFor()
  assert.match(await family(), /^Georgia/)
  assert.equal(await size(), '23px')
  assert.equal(await theme(), other.toLowerCase())
  await open()
  await pick(first).click()
  assert.equal(await theme(), was)
  await settings.getByRole('button', { name: 'Text size', exact: true }).click()
  await page.getByRole('option', { name: '17', exact: true }).click()
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'detached' })
})

test('a table is made, changed by its menus and handles, and suggested changes to it can be taken back', async () => {
  fs.writeFileSync(path.join(app.folder, 'Birds.md'), 'Hello\n')
  await page.reload()
  await page.getByText('Birds', { exact: true }).first().click()
  const pane = page.locator('.editor-pane:not(.behind)')
  const cell = (text: string) => pane.locator('td, th').filter({ hasText: text }).first()
  const menu = page.getByRole('menu', { name: 'Table' })
  const act = async (text: string, name: string) => {
    await cell(text).click({ button: 'right' })
    await menu.getByRole('menuitem', { name }).click()
  }
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 3 })
    await page.mouse.move(to.x, to.y, { steps: 3 })
    await page.mouse.up()
  }
  const middle = async (l: import('playwright-core').Locator) => {
    const b = (await l.boundingBox())!
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  }
  const saved = (rows: string) => onDisk('Birds.md', (s) => s === `Hello\n\n${rows}\n`)
  // Its size is picked on a grid; the button may be behind the arrow.
  await pane.getByText('Hello').click()
  await page.keyboard.press('End')
  if (await pane.locator('.tool-more').count()) await pane.getByRole('button', { name: 'More tools' }).click()
  await pane.locator('.toolbar :not([inert]) > [aria-label=Table], .tool-pop [aria-label=Table]').last().click()
  await page.getByRole('menuitem', { name: '2 × 3', exact: true }).click()
  for (const word of ['Bird', 'Home', 'Dove', 'cliff', 'Swift', 'a|b']) {
    await page.keyboard.type(word)
    if (word !== 'a|b') await page.keyboard.press('Tab')
  }
  const first = '| Bird | Home |\n| --- | --- |\n| Dove | cliff |\n| Swift | a\\|b |'
  await saved(first)
  // While suggesting, each is one change, and all of it can be taken back.
  assert.match((await pane.locator('.mode-pick').getAttribute('title'))!, /^(⇧⌘E|Ctrl\+Shift\+E)$/)
  await pane.locator('.mode-pick').click()
  await page.getByRole('option', { name: 'Suggesting', exact: true }).click()
  await act('Dove', 'Insert column right')
  await page.keyboard.type('fast')
  await act('Dove', 'Delete row')
  await act('Swift', 'Insert row below')
  await page.keyboard.type('Rook')
  await saved('| Bird |  | Home |\n| --- | --- | --- |\n| Swift |  | a\\|b |\n| Rook |  |  |')
  assert.equal(await pane.locator('.docbar .count').innerText(), '3')
  await pane.locator('.review-button').click()
  await page.getByRole('button', { name: 'Reject all' }).first().click()
  await saved(first)
  await pane.locator('.mode-pick').click()
  await page.getByRole('option', { name: /^Editing/ }).click()
  // A row and a column are moved by their handles.
  await cell('Swift').hover()
  await drag(await middle(pane.getByRole('button', { name: 'Row', exact: true })), await middle(cell('Bird')))
  await cell('Home').hover()
  await drag(await middle(pane.getByRole('button', { name: 'Column', exact: true })), { ...(await middle(cell('Bird'))), x: (await cell('Bird').boundingBox())!.x })
  await cell('Bird').click({ button: 'right' })
  await menu.getByRole('menuitemradio', { name: 'Align right' }).click()
  // The header cannot be dragged off the top.
  await cell('Home').hover()
  await drag(await middle(pane.getByRole('button', { name: 'Row', exact: true })), await middle(cell('Dove')))
  await saved('| Home | Bird |\n| --- | ---: |\n| a\\|b | Swift |\n| cliff | Dove |')
  // A border is dragged. The file does not say so, but it stays.
  const width = async () => Math.round((await cell('Home').boundingBox())!.width)
  const before = await width()
  await cell('Home').hover()
  const border = await middle(pane.locator('.table-border'))
  await drag(border, { ...border, x: border.x - 80 })
  const after = await width()
  assert.ok(Math.abs(before - 80 - after) < 5, `${before} → ${after}`)
  await page.waitForTimeout(800)
  await page.reload()
  await cell('Home').waitFor()
  assert.ok(Math.abs((await width()) - after) < 3)
  // And it can go.
  await act('Home', 'Delete table')
  await onDisk('Birds.md', (s) => s === 'Hello\n')
  await page.getByText('Notes', { exact: true }).first().click()
  await pane.getByText('The cat sat').waitFor()
})

test('hidden folders are switched on and off, one by one or all together', async () => {
  for (const f of ['.claude/Rules.md', '.notes/Secret.md']) {
    fs.mkdirSync(path.dirname(path.join(app.folder, f)), { recursive: true })
    fs.writeFileSync(path.join(app.folder, f), 'x\n')
  }
  const row = (name: string) => page.locator('.sidebar .tree-row.dir').filter({ hasText: name })
  const settings = page.getByRole('dialog', { name: 'Settings' })
  const flip = (name: string) => settings.getByRole('switch', { name, exact: true }).click()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await settings.getByRole('tab', { name: 'Hidden folders' }).click()
  await flip('.claude')
  await row('.claude').waitFor()
  assert.equal(await row('.notes').count(), 0)
  await flip('All')
  await row('.notes').waitFor()
  await flip('All')
  for (const name of ['.claude', '.notes']) await row(name).waitFor({ state: 'detached' })
  await flip('.claude')
  await row('.claude').waitFor()
  await page.reload()
  await row('.claude').waitFor()
  assert.equal(await row('.notes').count(), 0)
  await row('sub').waitFor()
})

test('an agent suggests a change, and one click accepts it', async () => {
  await ask('EDIT {"old_string":"cat","new_string":"dog"}')
  await page.getByText('Edited.', { exact: true }).waitFor()
  const accept = page.locator('.editor-pane:not(.behind)').getByRole('button', { name: /^Accept/ }).first()
  await accept.click()
  await page.locator('.editor-pane:not(.behind) ins.track').waitFor({ state: 'detached' })
  await onDisk('Notes.md', (s) => s.includes('The dog sat'))
})

test('an agent reads the comments and changes in a document in place, as Markdown', async () => {
  const pane = page.locator('.editor-pane:not(.behind)')
  fs.writeFileSync(path.join(app.folder, 'Read.md'), 'The team is very ready. The budget is very small.\n\nOld line.\n\n| Item | Cost |\n| --- | --- |\n| Ads | 10 |\n')
  await page.reload()
  await page.getByText('Read', { exact: true }).first().click()
  const note = async (word: string, text: string) => {
    await pane.getByText(word).first().dblclick({ position: { x: 8, y: 10 } })
    await pane.locator('.bubble').getByRole('button', { name: /^Comment/ }).click()
    await page.waitForFunction(() => document.activeElement?.closest('.editor-pane')?.contains(document.activeElement) && /^(TEXTAREA|INPUT)$/.test(document.activeElement.tagName))
    await page.keyboard.type(text)
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => !/^(TEXTAREA|INPUT)$/.test(document.activeElement!.tagName))
  }
  await note('The team is', 'which one?')
  await note('Old line', 'why?')
  await ask('EDIT ' + JSON.stringify({ edits: [{ old_string: 'budget is very small', new_string: 'budget is **small**' }, { old_string: 'Old line.\n\n', new_string: '' }, { old_string: '| Ads | 10 |', new_string: '| Ads | 15 |' }] }))
  await onDisk('Read.md', (s) => s.includes('15'))
  const out = path.join(app.data, 'read.txt')
  const read = async () => {
    fs.rmSync(out, { force: true })
    await ask('READ ' + out)
    for (let i = 0; i < 100 && !fs.existsSync(out); i++) await page.waitForTimeout(50)
    return fs.readFileSync(out, 'utf8').replace(/ id="[^"]*"/g, '')
  }
  const text = `<document path="${path.join(app.folder, 'Read.md')}">\nThe team is very ready. The budget is **small**.\n\n| Item | Cost |\n| --- | --- |\n| Ads | 15 |\n</document>`
  const first = '<change by="codex">\nThe team is very ready. The budget is <deleted>very small</deleted><inserted>**small**</inserted>.\n</change>'
  const rest = '<change by="codex">\nThe team is very ready. The budget is **small**.\n<deleted>\nOld line.\n</deleted>\n</change>\n<change by="codex">\n| Ads | <deleted>10</deleted><inserted>15</inserted> |\n</change>\n</tracked_changes>'
  const waiting = '<tracked_changes>\nWaiting for the user to accept or reject. The document above reads as if all were accepted.\n'
  const comments = '<comments>\n<comment>\n<selected_text>The</selected_text> team is very ready. The budget is small.\n<message by="user">which one?</message>\n</comment>\n<comment>\n<selected_text>Old</selected_text>\nA tracked change deletes this text.\n<message by="user">why?</message>\n</comment>\n</comments>'
  assert.equal(await read(), [text, comments, waiting + first + '\n' + rest].join('\n\n'))
  await pane.getByRole('button', { name: /^Accept/ }).first().click()
  // What was accepted is told once.
  const settled = `<settled_changes>\nChanges of yours the user has accepted or rejected since you last read this.\n${first.replace('<change by="codex">', '<accepted>').replace('</change>', '</accepted>')}\n</settled_changes>`
  assert.equal(await read(), [text, comments, waiting + rest, settled].join('\n\n'))
  assert.equal(await read(), [text, comments, waiting + rest].join('\n\n'))
})

test('rejecting a suggestion leaves the one right beside it', async () => {
  const pane = page.locator('.editor-pane:not(.behind)')
  fs.writeFileSync(path.join(app.folder, 'Side.md'), '| Bird |\n| --- |\n| Dove |\n')
  await page.reload()
  await page.getByText('Side', { exact: true }).first().click()
  await pane.locator('td', { hasText: 'Dove' }).waitFor()
  for (const bird of ['Swift', 'Rook']) {
    await ask(`TABLE {"edits":[{"action":"add_row","cells":["${bird}"]}]}`)
    await onDisk('Side.md', (s) => s.includes(bird))
  }
  await pane.locator('.docbar .count', { hasText: /^2$/ }).waitFor()
  await pane.getByRole('button', { name: /^Reject/ }).first().click()
  await onDisk('Side.md', (s) => s === '| Bird |\n| --- |\n| Dove |\n| Rook |\n')
})

test('as an app its bar stands clear of the window\'s own buttons, with the pen before it', async () => {
  // In a browser tab there is no pen.
  assert.equal(await page.locator('.app-pen').first().isVisible(), false)
  const own = await browser.newPage({ viewport: { width: 1300, height: 800 } })
  try {
    // What an installed app is told when its title bar is hidden: 78 pixels are taken on the left, 60 on the right.
    await own.addInitScript(`{
      const overlay = Object.assign(new EventTarget(), { visible: true, getTitlebarAreaRect: () => new DOMRect(78, 0, innerWidth - 138, 33) })
      Object.defineProperty(navigator, 'windowControlsOverlay', { value: overlay })
    }`)
    await own.goto(app.url)
    await own.locator('.sidebar').getByText('Notes', { exact: true }).click()
    const pen = own.locator('.app-pen')
    const clear = async (what: string) => {
      await own.waitForTimeout(350)
      assert.equal(await pen.count(), 1, what)
      assert.ok((await pen.boundingBox())!.x >= 78, what)
      for (const b of await own.locator('.topbar button, .chat-head button, .side-top button').all()) {
        const box = await b.boundingBox()
        if (box) assert.ok(box.x >= 78 && box.x + box.width <= 1240, `${what}: ${await b.getAttribute('aria-label')} at ${box.x}`)
      }
    }
    await clear('All open')
    await own.getByRole('button', { name: 'Toggle chat' }).click()
    await clear('No chat')
    await own.getByRole('button', { name: 'Toggle workspace' }).click()
    await clear('Only the document')
    await own.locator('.prose').click()
    while (await own.locator('.topbar .tab').count()) await own.keyboard.press(process.platform === 'darwin' ? 'Control+w' : 'Alt+w')
    await clear('Only the chat')
    // With nothing left to close, the browser is not left to close the window.
    await own.evaluate(() => addEventListener('keydown', (e) => ((window as any).held = e.defaultPrevented)))
    await own.keyboard.press(`${MOD}+w`)
    assert.equal(await own.evaluate(() => (window as any).held), true)
  } finally {
    await own.close()
  }
})

test('settings open and close with their shortcut, from the text too', async () => {
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await page.locator('.editor-pane:not(.behind) .prose').click()
  await page.keyboard.press(`${MOD}+Comma`)
  await settings.waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await settings.waitFor({ state: 'detached' })
})

test('closing a tab closes the chat or the document, whichever is in use', async () => {
  const docs = page.locator('.topbar .tab')
  const chats = page.getByRole('tablist', { name: 'Open chats' }).locator('.tab')
  // What a window of its own gets from the browser, and the keys that always work.
  for (const keys of [`${MOD}+w`, process.platform === 'darwin' ? 'Control+w' : 'Alt+w']) {
    fs.writeFileSync(path.join(app.folder, 'Shut.md'), 'Shut me\n')
    await page.reload()
    await page.locator('.sidebar').getByText('Shut', { exact: true }).click()
    await page.locator('.editor-pane:not(.behind)').getByText('Shut me').click()
    // An empty chat would be used for the new one.
    await ask('Hello')
    await page.getByText('Heard: Hello').last().waitFor()
    const [d, c] = [await docs.count(), await chats.count()]
    await page.getByRole('button', { name: 'New chat', exact: true }).click()
    await ask('Bye')
    await page.getByText('Heard: Bye').last().waitFor()
    assert.equal(await chats.count(), c + 1)
    // A click on the words of a chat puts the cursor nowhere, but is in the chat all the same.
    await page.getByText('Heard: Bye').last().click()
    await page.keyboard.press(keys)
    await page.waitForTimeout(150)
    assert.deepEqual([await docs.count(), await chats.count()], [d, c], keys)
    await page.locator('.editor-pane:not(.behind)').getByText('Shut me').click()
    await page.keyboard.press(keys)
    await page.waitForTimeout(150)
    assert.deepEqual([await docs.count(), await chats.count()], [d - 1, c], keys)
  }
  await page.locator('.sidebar').getByText('Notes', { exact: true }).click()
  await page.locator('.editor-pane:not(.behind)').getByText('The dog sat').waitFor()
})

test('the page has as much room on its left as on its right', async () => {
  const was = page.viewportSize()!
  const sides = () =>
    page.locator('.editor-pane:not(.behind) .page').evaluate((el) => {
      const [out, text] = [el.getBoundingClientRect(), el.querySelector('.prose')!.getBoundingClientRect()]
      return [text.left - out.left, out.right - text.right].map(Math.round)
    })
  for (const width of [1240, 1400, 1900]) {
    await page.setViewportSize({ width, height: was.height })
    await page.waitForTimeout(150)
    const [left, right] = await sides()
    assert.equal(left, right, `In a window ${width} wide`)
    assert.ok(left >= 28)
  }
  await page.setViewportSize(was)
})

test('a panel is folded and opened again by its button, and the tabs keep their place', async () => {
  const at = async (l: import('playwright-core').Locator) => Math.round((await l.boundingBox())!.x)
  const tab = page.locator('.topbar .tab').first()
  const side = page.getByRole('button', { name: 'Toggle workspace' })
  const before = [await at(side), await at(tab)]
  // The tabs come right after the button, over the panel.
  assert.ok(before[1] < before[0] + 40, String(before))
  for (const [name, panel] of [['Toggle workspace', page.locator('.sidebar')], ['Toggle chat', page.locator('.chat')]] as const) {
    const button = page.getByRole('button', { name })
    assert.equal(await button.count(), 1, name)
    await button.click()
    await page.mouse.move(700, 500)
    await panel.waitFor({ state: 'detached' })
    assert.deepEqual([await at(side), await at(tab)], before)
    await button.click()
    await panel.waitFor()
    assert.equal(await button.count(), 1, name)
  }
})

test('folded, the workspace shows while the pointer is on its button or on it', async () => {
  const sidebar = page.locator('.sidebar')
  const button = page.getByRole('button', { name: 'Toggle workspace' })
  const places = async () => {
    const out: number[] = []
    for (const l of [button, sidebar.locator('.ws-button'), sidebar.getByText('Notes', { exact: true })]) {
      const b = (await l.boundingBox())!
      out.push(...[b.x, b.y, b.width].map(Math.round))
    }
    return out
  }
  const open = await places()
  await button.click()
  await page.mouse.move(700, 500)
  await sidebar.waitFor({ state: 'detached' })
  await button.hover()
  await sidebar.waitFor()
  // On to the panel, where it stays.
  await sidebar.getByText('Notes', { exact: true }).hover()
  // Everything is where it is when the panel is open.
  assert.deepEqual(await places(), open)
  await page.waitForTimeout(400)
  assert.equal(await sidebar.count(), 1)
  await page.mouse.move(700, 500)
  await sidebar.waitFor({ state: 'detached' })
  // It slides there, and a click keeps it: then it stays put and the page makes room, bit by bit.
  const film = `(async () => {
    const seen = []
    for (const until = performance.now() + 600; performance.now() < until; await new Promise(requestAnimationFrame)) {
      const side = document.querySelector('.sidebar')
      seen.push([side ? Math.round(side.getBoundingClientRect().left) : null, Math.round(document.querySelector('.main').getBoundingClientRect().left)])
    }
    return seen
  })()`
  type Film = [number | null, number][]
  const between = (xs: (number | null)[], low: number, high: number) => new Set(xs.filter((x) => x !== null && x > low && x < high)).size
  let filmed = page.evaluate(film) as Promise<Film>
  await button.hover()
  let seen = await filmed
  assert.ok(between(seen.map((f) => f[0]), -200, -2) >= 3, `Did not slide: ${JSON.stringify(seen)}`)
  assert.ok(seen.every((f) => f[1] === 0))
  filmed = page.evaluate(film) as Promise<Film>
  await button.click()
  seen = await filmed
  assert.ok(seen.every((f) => f[0] === 0), `Did not stay: ${JSON.stringify(seen)}`)
  assert.ok(between(seen.map((f) => f[1]), 2, 200) >= 3, `Did not slide: ${JSON.stringify(seen)}`)
  await page.mouse.move(700, 500)
  await page.waitForTimeout(400)
  assert.equal(await sidebar.count(), 1)
})

test('a table changed all over comes back whole when it is rejected', async () => {
  const pane = page.locator('.editor-pane:not(.behind)')
  const first = '| kim | x |\n| ---: | ---: |\n| 1 | hana |\n| 1 |  |\n| **dan** | rosa |\n'
  const second = '| ola | eve | quin | kim |\n| --- | ---: | --- | ---: |\n| **eva** | hana | olaf | 1 |\n| ros |  | iris | 1 |\n| mia | rosa | irma | **dan** |\n'
  fs.writeFileSync(path.join(app.folder, 'Whole.md'), first)
  await page.reload()
  await page.getByText('Whole', { exact: true }).first().click()
  await pane.locator('td', { hasText: 'hana' }).waitFor()
  await ask('EDIT ' + JSON.stringify({ old_string: first.trim(), new_string: second.trim() }))
  await onDisk('Whole.md', (s) => s === second)
  await pane.locator('.review-button').click()
  await page.getByRole('button', { name: 'Reject all' }).first().click()
  await onDisk('Whole.md', (s) => s === first)
  // Its only column taken out for a new one, over rows that are only suggested too.
  const lone = '| anna |\n| ---: |\n| quin |\n| tess |\n'
  fs.writeFileSync(path.join(app.folder, 'Lone.md'), lone)
  await page.reload()
  await page.getByText('Lone', { exact: true }).first().click()
  await pane.locator('td', { hasText: 'quin' }).waitFor()
  await ask('TABLE {"edits":[{"action":"add_column","text":"pia","cells":["gus","ben"]}]}')
  await onDisk('Lone.md', (s) => s.includes('| tess | ben |'))
  await ask('TABLE {"edits":[{"action":"delete_column","column":"anna"},{"action":"add_row","cells":["ned"]}]}')
  await onDisk('Lone.md', (s) => s === '| pia |\n| --- |\n| gus |\n| ben |\n| ned |\n')
  await pane.locator('.docbar .count', { hasText: /^3$/ }).waitFor()
  // Without the new one no column is left, and so no table, until the rest is rejected too.
  await pane.locator('th', { hasText: 'pia' }).click()
  await pane.getByRole('button', { name: 'Reject suggestion' }).nth(1).click()
  await onDisk('Lone.md', (s) => !s.trim())
  await pane.locator('.review-button').click()
  await page.getByRole('button', { name: 'Reject all' }).first().click()
  await onDisk('Lone.md', (s) => s === lone)
})

test('an agent changes a table, and only what it changed is marked', async () => {
  const pane = page.locator('.editor-pane:not(.behind)')
  const rows = (...lines: string[]) => lines.map((l) => `| ${l} |\n`).join('')
  const first = rows('Task | Owner | Due', '--- | --- | ---', 'Draft | Anna | Monday', 'Review | Ben | Friday', 'Ship | Cara | Sunday')
  fs.writeFileSync(path.join(app.folder, 'Plan.md'), first)
  await page.reload()
  await page.getByText('Plan', { exact: true }).first().click()
  await pane.locator('td', { hasText: 'Anna' }).waitFor()
  const count = async (n: number) => {
    await pane.locator('.docbar .count', { hasText: new RegExp(`^${n}$`) }).waitFor()
  }
  const settle = async (name: string) => {
    if (await page.getByRole('button', { name }).first().isHidden()) await pane.locator('.review-button').click()
    await page.getByRole('button', { name }).first().click()
  }
  const call = (edits: unknown[], more = {}) => ask('TABLE ' + JSON.stringify({ edits, ...more }))
  // Rows and columns by what they say, all in one go.
  await call([
    { action: 'set_cell', row: 'Draft', column: 'Owner', text: '**Dan**' },
    { action: 'delete_row', row: 'Review' },
    { action: 'add_row', cells: { Task: 'Rest', Due: 'a|b' }, after: 'Ship' },
    { action: 'add_column', text: 'Done', cells: ['yes'], after: 'Task' },
    { action: 'align_column', column: 'Due', align: 'right' },
  ])
  const second = rows('Task | Done | Owner | Due', '--- | --- | --- | ---:', 'Draft | yes | **Dan** | Monday', 'Ship |  | Cara | Sunday', 'Rest |  |  | a\\|b')
  await onDisk('Plan.md', (s) => s === second)
  await count(5)
  await settle('Reject all')
  await onDisk('Plan.md', (s) => s === first)
  // The same by rewriting the table as text: a row in, a row moved.
  await ask('EDIT ' + JSON.stringify({ old_string: first.trim(), new_string: rows('Task | Owner | Due', '--- | --- | ---', 'Ship | Cara | Sunday', 'Draft | Anna | Monday', 'Test | Eve | Saturday', 'Review | Ben | Friday').trim() }))
  await count(2)
  assert.equal(await pane.locator('table').count(), 1)
  await settle('Accept all')
  const third = rows('Task | Owner | Due', '--- | --- | ---', 'Ship | Cara | Sunday', 'Draft | Anna | Monday', 'Test | Eve | Saturday', 'Review | Ben | Friday')
  await onDisk('Plan.md', (s) => s === third)
  // One edit that cannot be done, and none of them is.
  await call([{ action: 'delete_row', row: 'Ship' }, { action: 'delete_row', row: 'Nap' }])
  await page.getByText(/Nothing was changed. Edit 2: There is no row “Nap”. The rows are: 1 “Draft”/).waitFor()
  assert.equal(fs.readFileSync(path.join(app.folder, 'Plan.md'), 'utf8'), third)
  await call([{ action: 'move_column', column: 'Due', after: 0 }], { mode: 'direct' })
  await onDisk('Plan.md', (s) => s.startsWith('| Due | Task | Owner |\n') && s.includes('| Sunday | Ship | Cara |'))
  assert.equal(await pane.locator('.track').count(), 0)
  await page.getByText('Notes', { exact: true }).first().click()
  await pane.getByText('The dog sat').waitFor()
})

test('says what a button is for at once, and puts its title back', async () => {
  const button = page.getByRole('button', { name: 'New chat', exact: true })
  const title = (await button.getAttribute('title'))!
  await button.hover()
  await page.locator('.tip.on', { hasText: title }).waitFor({ timeout: 400 })
  await page.mouse.move(600, 500)
  await page.locator('.tip.on').waitFor({ state: 'detached' })
  assert.equal(await button.getAttribute('title'), title)
})

test('a chat is renamed from its right-click menu', async () => {
  const tab = page.getByRole('tablist', { name: 'Open chats' }).locator('.tab').first()
  await tab.click({ button: 'right' })
  await page.getByRole('button', { name: 'Rename', exact: true }).click()
  await page.locator('.tab-input').waitFor()
  await page.waitForTimeout(100)
  await page.keyboard.type('Dog edits')
  await page.keyboard.press('Enter')
  await tab.getByText('Dog edits').waitFor()
  // Esc leaves the name alone.
  await tab.dblclick()
  await page.waitForTimeout(100)
  await page.keyboard.type('no')
  await page.keyboard.press('Escape')
  await tab.getByText('Dog edits').waitFor()
  await page.reload()
  await tab.getByText('Dog edits').waitFor()
})

test('asks before a document goes to the Trash or an agent is stopped', async () => {
  const other = page.locator('.sidebar .tree-row', { hasText: 'Other' })
  await other.hover()
  await other.getByRole('button', { name: /^Move Other(\.md)? to Trash$/ }).click()
  await page.getByRole('alertdialog', { name: /^Move “.*Other\.md” to the Trash\?$/ }).getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('alertdialog').waitFor({ state: 'detached' })
  assert.equal(await other.count(), 1)
  const tabs = page.getByRole('tablist', { name: 'Open chats' }).locator('.tab')
  await page.getByRole('button', { name: 'New chat', exact: true }).click()
  const count = await tabs.count()
  await ask(`WAIT ${path.join(app.folder, 'pids.json')}`)
  const last = tabs.last()
  await last.getByTitle('Working').waitFor()
  const question = page.getByRole('alertdialog', { name: 'Codex is still working.' })
  const close = () => last.getByRole('button', { name: /^Close / }).click()
  await close()
  await question.getByRole('button', { name: 'Cancel' }).click()
  assert.equal(await tabs.count(), count)
  await last.getByTitle('Working').waitFor()
  await close()
  await question.getByRole('button', { name: 'Stop and close' }).click()
  await page.waitForFunction((n) => document.querySelectorAll('[aria-label="Open chats"] .tab').length === n, count - 1)
})

test('a message waits for the agent, or is sent while it works', async () => {
  const chat = page.locator('.chat')
  const last = async (n: number) => (await chat.locator('.msg').allInnerTexts()).slice(-n).map((t) => t.trim())
  const now = chat.getByRole('button', { name: 'Send now' })
  await page.getByRole('button', { name: 'New chat', exact: true }).click()
  await ask('LISTEN')
  await chat.getByText('Listening.').waitFor()
  await ask('go left')
  await now.waitFor()
  // Waiting, it is not among the messages.
  assert.equal(await chat.locator('.msg.user').count(), 1)
  await now.click()
  await chat.getByText('Steered: go left').waitFor()
  await now.waitFor({ state: 'detached' })
  assert.deepEqual((await last(3)).map((t) => t.split('\n')[0]), ['Listening.', 'go left', 'Steered: go left'])
  // With the keys it does not wait at all.
  await ask('LISTEN')
  await chat.getByText('Listening.').nth(1).waitFor()
  await chat.locator('textarea').fill('go right')
  await page.keyboard.press(`${MOD}+Enter`)
  await chat.getByText('Steered: go right').waitFor()
  // Left alone, it goes out when the agent is done.
  await ask('LISTEN')
  await chat.getByText('Listening.').nth(2).waitFor()
  await ask('later')
  await chat.locator('textarea').fill('go on')
  await page.keyboard.press(`${MOD}+Enter`)
  await chat.getByText('Heard: later').waitFor()
  assert.equal(await chat.locator('.queued').count(), 0)
})

test('any file can be dropped into the chat', async () => {
  const chat = page.locator('.chat')
  const drop = async (...files: [name: string, type: string, text: string][]) => {
    const data = await page.evaluateHandle((files) => {
      const d = new DataTransfer()
      for (const [name, type, text] of files) d.items.add(new File([text], name, { type }))
      return d
    }, files)
    await chat.dispatchEvent('drop', { dataTransfer: data })
  }
  const box = chat.locator('textarea')
  await drop(['Report.pdf', 'application/pdf', '%PDF'], ['Broken.png', 'image/png', 'not a picture'], ['Other.md', '', fs.readFileSync(path.join(app.folder, 'sub/Other.md'), 'utf8')])
  await chat.getByRole('button', { name: 'Remove Broken.png' }).click()
  // One of the folder's own documents is named, not copied.
  await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.chat textarea')!.value === '@sub/Other.md ')
  await box.fill('')
  await chat.getByRole('button', { name: 'Send', exact: true }).click()
  await chat.locator('.msg.user').last().getByText('Report.pdf').waitFor()
  assert.equal(await chat.locator('.held-files').count(), 0)
  assert.equal(await chat.locator('.msg.user').last().locator('.file-chip').count(), 1)
})

test('says what to do when there is no agent', async () => {
  const bare = await startApp({ 'a.md': 'a\n' }, false)
  const window = await browser.newPage()
  try {
    await window.goto(bare.url)
    await window.getByText('2ndraft needs an agent').waitFor()
  } finally {
    await window.close()
    await bare.stop()
  }
})

test('starts with a folder to open, and then shows what is in it', async () => {
  const fresh = await startApp({ 'Draft.md': 'My own words\n', 'Later.md': 'Not yet\n' }, true, undefined, false)
  const context = await browser.newContext()
  const [first, other] = [await context.newPage(), await (await browser.newContext()).newPage()]
  for (const w of [first, other]) w.on('pageerror', (e) => errors.push(String(e)))
  try {
    await other.goto(fresh.url)
    await other.getByText('Open a folder to start').waitFor()
    await first.goto(fresh.url)
    // The list of folders comes only after a path was pasted, which must stay.
    let list!: () => void
    const pasted = new Promise<void>((r) => (list = r))
    await first.route('**/api/dirs', (r) => pasted.then(() => r.continue()))
    await first.getByRole('button', { name: 'Open folder' }).click()
    await first.getByLabel('Search this folder, or paste a path').fill(fresh.folder)
    list()
    await first.getByRole('button', { name: 'Home' }).first().waitFor()
    await first.keyboard.press('Enter')
    await first.getByRole('button', { name: 'Open “My notes”' }).click()
    // The first document is there at once, not an empty page.
    await first.getByText('My own words').waitFor()
    assert.equal(await first.getByText('Open a folder to start').count(), 0)
    // Another window that was waiting follows.
    await other.evaluate(() => window.dispatchEvent(new Event('focus')))
    await other.getByText('My own words').waitFor()
    // It is what opens the next time 2ndraft starts.
    assert.equal(JSON.parse(fs.readFileSync(path.join(fresh.data, 'config.json'), 'utf8')).workspace, fresh.folder)
    // Nothing of ours was put among the user's files.
    assert.deepEqual(fs.readdirSync(fresh.folder).sort(), ['Draft.md', 'Later.md'])
    await first.reload()
    await first.getByText('My own words').waitFor()
  } finally {
    await context.close()
    await other.context().close()
    await fresh.stop()
  }
})

test('nothing broke on the way', () => assert.deepEqual(errors, []))

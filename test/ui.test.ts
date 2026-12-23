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
  await settings.getByRole('button', { name: 'Delete House style' }).click()
  await close()
  assert.equal(await pane.getByRole('button', { name: 'House style' }).count(), 0)
  await pane.getByRole('button', { name: 'Shorten' }).click()
  await page.getByText('Heard: Half as long.').waitFor()
  // The gear in the left panel opens them too.
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await settings.getByRole('button', { name: /^Move Critique/ }).dragTo(row('Unslop'), { targetPosition: { x: 60, y: 4 } })
  assert.equal(await selected.getByLabel('Name', { exact: true }).first().inputValue(), 'Critique')
  await settings.getByRole('button', { name: /^Move Fix grammar/ }).press('ArrowUp')
  await close()
  // One that was added and left empty is not kept.
  await askBox()
  await pane.getByRole('button', { name: 'Add a quick prompt' }).click()
  await close()
  assert.deepEqual(await pane.locator('.ask-chips button').allInnerTexts(), ['Critique', 'Unslop', 'Fix grammar', 'Shorten', ''])
  await page.keyboard.press('Escape')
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
  await box.pressSequentially('/ti')
  assert.deepEqual(await list.getByRole('option').allInnerTexts(), ['Tighten'])
  await page.keyboard.press('Enter')
  await told('Tighten this up')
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
  assert.equal(await whole.getByRole('listitem').count(), 3)
  await whole.getByRole('listitem', { name: 'Stronger opening' }).getByLabel('Instructions').fill('Start with the pigeon.')
  await whole.getByRole('button', { name: /^Stronger opening: no shortcut/ }).click()
  await page.keyboard.press(`${MOD}+Alt+j`)
  await whole.getByRole('button', { name: /^Stronger opening: .*J/ }).waitFor()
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

test('the font is picked in the toolbar and kept', async () => {
  const family = () => page.locator('.editor-pane:not(.behind) .prose').evaluate((el) => getComputedStyle(el).fontFamily)
  assert.match(await family(), /^Calibri, Carlito/)
  await page.getByRole('button', { name: 'Font', exact: true }).click()
  await page.getByRole('option', { name: 'Georgia' }).click()
  assert.match(await family(), /^Georgia/)
  await page.reload()
  await page.locator('.editor-pane:not(.behind)').getByText('The cat sat').waitFor()
  assert.match(await family(), /^Georgia/)
})

test('an agent suggests a change, and one click accepts it', async () => {
  await ask('EDIT {"old_string":"cat","new_string":"dog"}')
  await page.getByText('Edited.', { exact: true }).waitFor()
  const accept = page.locator('.editor-pane:not(.behind)').getByRole('button', { name: /^Accept/ }).first()
  await accept.click()
  await page.locator('.editor-pane:not(.behind) ins.track').waitFor({ state: 'detached' })
  await onDisk('Notes.md', (s) => s.includes('The dog sat'))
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

test('nothing broke on the way', () => assert.deepEqual(errors, []))

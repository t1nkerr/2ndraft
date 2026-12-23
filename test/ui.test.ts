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
  const other = await page.locator('kbd').first().textContent()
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

test('an agent suggests a change, and one click accepts it', async () => {
  await ask('EDIT {"old_string":"cat","new_string":"dog"}')
  await page.getByText('Edited.', { exact: true }).waitFor()
  const accept = page.locator('.editor-pane:not(.behind)').getByRole('button', { name: /^Accept/ }).first()
  await accept.click()
  await page.locator('.editor-pane:not(.behind) ins.track').waitFor({ state: 'detached' })
  await onDisk('Notes.md', (s) => s.includes('The dog sat'))
})

test('says what a button is for at once, and puts its title back', async () => {
  const button = page.getByRole('button', { name: 'New chat' })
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

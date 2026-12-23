// Films the real, built app: drives it in Chrome and keeps a sharp still of every state, with where things are.
import { spawn, execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { install } from '../test/app'

const ROOT = path.resolve(import.meta.dirname, '..')
const OUT = path.join(ROOT, 'promo/.build')
const SHOTS = path.join(OUT, 'shots')
if (!process.argv.includes('--still')) fs.rmSync(SHOTS, { recursive: true, force: true })
fs.mkdirSync(SHOTS, { recursive: true })

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), '2ndraft-film-')))
const folder = path.join(home, 'Documents/My notes')
// `--still` takes only the picture in the project's README.
const still = process.argv.includes('--still')
const SLOP = "Pigeons aren't just birds, they're a testament to nature's rich tapestry."
const files: Record<string, string> = {
  'Field guide.md': `# A field guide to city pigeons

Most people walk past pigeons without a second look. That is a mistake. They are descended from rock doves, birds of sea cliffs, and to a pigeon an office block is simply a very good cliff.

## Finding their way home

A homing pigeon released hundreds of miles away in a place it has never been will usually be back by dinner. It seems to use the sun, the smell of the land and the pull of the earth's magnetic field, and near home it follows roads.

## What to look for

${still ? '' : SLOP + ' Here are three things to check on the next one you pass:\n\n'}- The iridescent collar, which is brighter in males
- The head bob, which holds the bird's view still while it walks
- Pairs, since pigeons mostly mate for life
`,
  'Outline.md': '# Outline\n',
  'Research/Navigation.md': '# Navigation\n\nGPS tracks show pigeons following motorways and turning at junctions.\n',
  'Research/Sources.md': '# Sources\n',
}
for (const [n, t] of Object.entries(files)) {
  fs.mkdirSync(path.dirname(path.join(folder, n)), { recursive: true })
  fs.writeFileSync(path.join(folder, n), t)
}
const bin = path.join(home, 'bin')
fs.mkdirSync(bin)
fs.symlinkSync(process.execPath, path.join(bin, 'node'))
install(bin, 'claude', path.join(ROOT, 'promo/agent.js'))

const PORT = '4891'
const server = spawn(process.execPath, [path.join(ROOT, 'node_modules/tsx/dist/cli.mjs'), path.join(ROOT, 'server/index.ts'), folder], {
  env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, PORT, SECOND_DRAFT_DATA: path.join(home, 'data'), PROMO_LOG: path.join(OUT, 'prompts.log'), ...(still ? { PROMO_STILL: '1' } : {}) },
  stdio: ['ignore', 'pipe', 'inherit'],
})
await new Promise<void>((r) => server.stdout!.on('data', (d) => String(d).includes('running at') && r()))

const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1440, height: 810 }, deviceScaleFactor: 3, colorScheme: 'dark' })
page.setDefaultTimeout(9000)
await page.addInitScript('globalThis.__name = (f) => f') // the bundler wraps functions in this
const meta: any = { shots: {} }
const pane = page.locator('.editor-pane:not(.behind)')

async function shot(name: string, settle = 350) {
  if (still) return
  // Nothing half-way: no transitions, no blinking.
  await page.waitForTimeout(settle)
  await page.screenshot({ path: path.join(SHOTS, name + '.png'), animations: 'disabled', caret: 'initial' })
  meta.shots[name] = await page.evaluate(() => {
    const box = (e: Element) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map((n) => +n.toFixed(2)) }
    const q = (s: string) => [...document.querySelectorAll('.editor-pane:not(.behind) ' + s)].map(box)
    return { yes: q('.marker:not(.by-comment) .marker-yes'), no: q('.marker:not(.by-comment) .marker-no'), talk: q('.marker.by-comment .marker-open'), markers: q('.marker'), cards: q('.card'), p: q('.prose p'), tracks: q('.track'),
      // What moves is hidden in the still, and drawn again in the film.
      spins: [...document.querySelectorAll('.spin')].map(box), dots: [...document.querySelectorAll('.thinking i')].map(box) }
  })
}
try {
  await page.goto(`http://localhost:${PORT}`)
  if (!still) await page.addStyleTag({ content: '.spin, .thinking i { visibility: hidden !important }' })
  await page.getByText('Field guide', { exact: true }).first().click()
  await page.getByText('Most people').waitFor()
  // The writer's own pass: an edit that is tracked, and a comment.
  const spot = (l: import('playwright-core').Locator) => l.evaluate((b) => { const r = b.getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })
  const suggesting = page.getByRole('option', { name: /Suggesting/ })
  await page.mouse.move(700, 790)
  await shot('m-editing')
  meta.pill = await spot(page.locator('.mode-pick'))
  await page.locator('.mode-pick').click()
  await suggesting.waitFor()
  await shot('m-menu')
  meta.pick = await spot(suggesting)
  await suggesting.click()
  await page.mouse.move(700, 790)
  // The words of a change stand side by side, which a spell checker takes for one.
  await pane.locator('.prose').evaluate((e) => e.setAttribute('spellcheck', 'false'))
  await shot('00-plain')
  const DOC = { x: 236, y: 90, width: 784, height: 540 }
  /** Drag across some words, and say where that was. */
  const drag = async (words: string) => {
    const at = await page.evaluate((words) => {
      const w = document.createTreeWalker(document.querySelector('.editor-pane:not(.behind) .prose')!, NodeFilter.SHOW_TEXT)
      let n: Node | null
      while ((n = w.nextNode())) {
        const i = n.textContent!.indexOf(words)
        if (i < 0) continue
        const r = document.createRange()
        r.setStart(n, i); r.setEnd(n, i + words.length)
        const all = [...r.getClientRects()].filter((b) => b.width > 1), a = all[0], b = all[all.length - 1]
        return [a.x + 1, a.y + a.height / 2, b.right, b.y + b.height / 2]
      }
      throw new Error('Not in the document: ' + words)
    }, words)
    await page.mouse.move(at[0], at[1]); await page.mouse.down(); await page.mouse.move(at[2], at[3], { steps: 8 }); await page.mouse.up()
    return at
  }
  const type = async (name: string, text: string, clip: { x: number; y: number; width: number; height: number }, by = 1) => {
    for (let i = by; i < text.length + by; i += by) {
      await page.keyboard.type(text.slice(i - by, i))
      if (still) continue
      await page.waitForTimeout(15)
      await page.screenshot({ path: path.join(SHOTS, `${name}-${String(i / by).padStart(2, '0')}.png`), clip, animations: 'disabled', caret: 'initial' })
    }
  }
  Object.assign(meta, { doc: DOC, marks: [], typed: { u1: 'Big mistake', c: 'really? check this', ask: 'I made some changes and left comments. Do another pass, and track your changes.' } })
  for (const [k, words] of [['u1', 'That is a mistake']]) {
    meta.marks.push(await drag(words))
    await shot(`${k}-sel`)
    await type(k, meta.typed[k], DOC, 2)
    await shot(`${k}-done`)
  }
  meta.marks.push(await drag('it follows roads'))
  await shot('c-sel')
  const commentButton = page.locator('button', { hasText: /^\s*Comment\s*$/ }).first()
  meta.commentButton = await commentButton.evaluate((b) => { const r = b.getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })
  await commentButton.click()
  await page.mouse.move(700, 790)
  await shot('c-draft')
  await type('c', meta.typed.c, DOC, 2)
  await page.keyboard.press('Enter')
  await shot('c-done')

  // Then the agent's. Nothing selected, so that it is about the whole page.
  await pane.locator('.prose h1').click()
  await page.waitForTimeout(200)
  const box = page.locator('.chat textarea').last()
  await box.click()
  const at = await page.locator('.composer-foot').last().evaluate((e) => { const r = e.parentElement!.getBoundingClientRect(); return [r.x - 4, r.y - 34, r.width + 8, r.height + 38].map(Math.round) })
  Object.assign(meta, { composer: at, send: await page.getByRole('button', { name: 'Send' }).last().evaluate((b) => { const r = b.getBoundingClientRect(); return [r.x, r.y, r.width, r.height] }) })
  await shot('a-ready')
  await type('ask', meta.typed.ask, { x: at[0], y: at[1], width: at[2], height: at[3] })
  await page.getByRole('button', { name: 'Send' }).last().click()
  await page.mouse.move(700, 790)
  await page.locator('.thinking').first().waitFor({ state: 'attached' })
  await shot('b-sent', 150)
  await page.locator('.tool-chip').first().waitFor()
  await shot('b-read', 150)
  await page.getByText('Searched the web').first().waitFor()
  await shot('b-search', 150)
  for (const [i, words] of ['cliff with better food', 'right down to the exits'].entries()) {
    await pane.locator('.prose ins', { hasText: words }).first().waitFor()
    await shot(`b-edit-${i + 1}`, 150)
  }
  await page.getByText('Kept your edit').first().waitFor()
  await page.mouse.move(700, 790)
  await shot('b-done')
  if (still) {
    const p = await browser.newPage({ viewport: { width: 1360, height: 850 }, deviceScaleFactor: 2, colorScheme: 'dark' })
    await p.goto(`http://localhost:${PORT}`)
    await p.getByText('Field guide', { exact: true }).first().click()
    await p.locator('.marker-yes').first().waitFor()
    await p.mouse.move(600, 800)
    await p.waitForTimeout(600)
    await p.screenshot({ path: path.join(ROOT, 'promo/screenshot.png'), animations: 'disabled' })
    throw 'done'
  }
  const click = async (sel: string, i = 0) => {
    await page.waitForTimeout(300)
    await pane.locator(sel).nth(i).click()
    await page.mouse.move(700, 790)
  }
  await click('.marker.by-comment .marker-open')
  await page.getByText('It holds up. A 2004').first().waitFor()
  await shot('d-card')
  await page.keyboard.press('Escape')
  await shot('d-shut')
  // One of the agent's changes is turned down, the rest go in.
  meta.clicks = []
  while (await pane.locator('.marker:not(.by-comment) .marker-yes').count()) {
    const k = meta.clicks.length === 2 ? 'no' : 'yes'
    await click(`.marker:not(.by-comment) .marker-${k}`)
    meta.clicks.push(k)
    await shot(`e-${meta.clicks.length}`)
  }

  // A sentence nobody wrote, selected from end to end.
  meta.select = await drag(SLOP)
  await shot('30-selected')
  const askButton = page.locator('.bubble-ask')
  meta.bubble = await askButton.evaluate((b) => { const r = b.getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })
  await askButton.click()
  await page.mouse.move(700, 790)
  await shot('31-ask')
  const chip = page.locator('.ask-chips button', { hasText: 'Unslop' })
  meta.chip = await chip.evaluate((b) => { const r = b.getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })
  await chip.click()
  await page.mouse.move(700, 790)
  await page.locator('.ask-pop').waitFor({ state: 'detached' })
  const bubble = page.getByText('Unslop this').last()
  await bubble.waitFor()
  await shot('33-sent', 200)
  meta.told = await bubble.evaluate((b) => { const r = b.getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })
  await pane.locator('.marker:not(.by-comment) .marker-yes').first().waitFor()
  await shot('34-work', 150)
  await page.getByText('Rewrote it in plain words').first().waitFor()
  await shot('34-change')
  await click('.marker:not(.by-comment) .marker-yes')
  await shot('35-accept')
} catch (e) {
  if (e !== 'done') {
    await page.screenshot({ path: path.join(OUT, 'error.png') })
    throw e
  }
} finally {
  await page.waitForTimeout(800)
  if (!still) meta.markdown = fs.readFileSync(path.join(folder, 'Field guide.md'), 'utf8')
  if (!still) fs.writeFileSync(path.join(OUT, 'meta.json'), JSON.stringify(meta, null, 1))
  await browser.close()
  server.kill()
  fs.rmSync(home, { recursive: true, force: true })
}
